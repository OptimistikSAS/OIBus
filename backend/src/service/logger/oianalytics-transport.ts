import Database from 'better-sqlite3';
import build from 'pino-abstract-transport';

import type { CryptoSettings } from '../../../shared/model/domain/engine.model';
import type { ScopeType } from '../../../shared/model/domain/logs.model';

import type { PinoLog } from '../../model/logs.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import type { Instant } from '../../model/types';
import { encryptionService } from '../encryption.service';
import { HTTPRequest } from '../http-request.utils';
import { toRevocationList } from '../utils-certificate';
import { buildHttpOptions, getUrl } from '../utils-oianalytics';
import { getTrustedCertificate, resolveTlsTrust, type TrustStore } from '../utils-tls';

interface OIAnalyticsLog {
  message: string;
  scopeType: 'SOUTH' | 'NORTH' | 'HISTORY_QUERY' | 'INTERNAL';
  scopeId: string | null;
  scopeName: string | null;
  itemId: string | null;
  itemName: string | null;
  groupId: string | null;
  groupName: string | null;
  timestamp: Instant;
  level: 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
}

const MAX_BATCH_LOG = 500;
// Logs kept while OIAnalytics does not take them (unreachable, slow): beyond, the oldest are dropped
const MAX_BUFFERED_LOGS = 10_000;
const MAX_BATCH_INTERVAL_S = 60;
const LEVEL_FORMAT: Record<string, 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'> = {
  '10': 'TRACE',
  '20': 'DEBUG',
  '30': 'INFO',
  '40': 'WARN',
  '50': 'ERROR'
};
const LOGS_OIANALYTICS_ENDPOINT = '/api/oianalytics/oibus/logs';
const SEND_TIMEOUT_MS = 30_000;
// thread-stream gives the worker 10s to close (and blocks the main thread meanwhile) before failing with
// "end() took too long": the last send must give up well before that when OIAnalytics is unreachable
const FINAL_SEND_TIMEOUT_MS = 5_000;

const SCOPE_TYPE_FORMAT: Record<ScopeType, 'SOUTH' | 'NORTH' | 'HISTORY_QUERY' | 'INTERNAL'> = {
  south: 'SOUTH',
  north: 'NORTH',
  'history-query': 'HISTORY_QUERY',
  internal: 'INTERNAL'
};

interface OIAnalyticsOptions {
  registrationSettings: OIAnalyticsRegistration;
  /** Path of oibus.db, where the current access token is read: it is renewed while the transport runs */
  configDatabasePath: string;
  interval: number;
  batchLimit?: number;
  cryptoSettings: CryptoSettings;
}

/**
 * Class to support logging to OIAnalytics
 */
class OianalyticsTransport {
  private readonly options: OIAnalyticsOptions;
  private sendOIALogsInterval: NodeJS.Timeout | null = null;
  private batchLogs: Array<OIAnalyticsLog> = [];
  private readonly batchLimit: number;
  // The batch being sent: one at a time, the logs keep coming meanwhile
  private sending: Promise<void> | null = null;
  private droppedLogs = 0;
  private stopping = false;
  private readonly configDatabase: Database.Database;
  private readonly selectToken: Database.Statement<[], { token: string | null }>;
  private readonly selectCertificate: Database.Statement<[string], { certificate: string; status: string; purposes: string }>;
  private readonly selectRevoked: Database.Statement<[], { name: string; format: 'x509' | 'ssh'; certificate: string; publicKey: string }>;
  // the trusted certificates of the store, refused once revoked or when not meant to trust a server (as
  // `CertificateService.getTrustedCertificate` refuses them), and the certificates revoked, read at each check: the HTTP
  // agent of the first request keeps it (see `HTTPRequest`), a certificate revoked since being refused too
  private readonly trustStore: TrustStore = {
    getTrustedCertificate: certificateId => {
      const row = this.selectCertificate.get(certificateId);
      if (!row) {
        throw new Error(`Certificate "${certificateId}" not found`);
      }
      if (row.status === 'revoked') {
        throw new Error(`Certificate "${certificateId}" was revoked`);
      }
      if (!(JSON.parse(row.purposes || '[]') as Array<string>).includes('trust')) {
        throw new Error(`Certificate "${certificateId}" is not meant for trusting a server`);
      }
      return row;
    },
    getRevocationList: () => toRevocationList(this.selectRevoked.all())
  };

  constructor(options: OIAnalyticsOptions) {
    this.options = options;
    this.batchLimit = this.options.batchLimit || MAX_BATCH_LOG;
    this.configDatabase = new Database(this.options.configDatabasePath, { readonly: true, fileMustExist: true });
    this.selectToken = this.configDatabase.prepare('SELECT token FROM registrations WHERE rowid=(SELECT MIN(rowid) FROM registrations);');
    this.selectCertificate = this.configDatabase.prepare('SELECT certificate, status, purposes FROM certificates WHERE id = ?;');
    this.selectRevoked = this.configDatabase.prepare(
      "SELECT name, format, certificate, public_key AS publicKey FROM certificates WHERE status = 'revoked';"
    );
    if (this.options.registrationSettings.host.endsWith('/')) {
      this.options.registrationSettings.host = this.options.registrationSettings.host.slice(
        0,
        this.options.registrationSettings.host.length - 1
      );
    }

    const batchInterval = this.options.interval > MAX_BATCH_INTERVAL_S ? MAX_BATCH_INTERVAL_S : this.options.interval;
    this.sendOIALogsInterval = setInterval(() => void this.flush(), (batchInterval || MAX_BATCH_INTERVAL_S) * 1000);
  }

  /**
   * Sends the next batch, unless there is no log to send or a batch is being sent: the logs keep coming meanwhile, and
   * the next batch is sent as soon as this one is if it is full already.
   */
  private flush = (): Promise<void> => {
    if (this.sending) return this.sending;
    if (this.batchLogs.length === 0) return Promise.resolve();
    this.sending = this.sendOIALogs()
      .catch((error: unknown) => console.error(`Error when sending logs to OIAnalytics. ${error}`))
      .finally(() => {
        this.sending = null;
        if (!this.stopping && this.batchLogs.length >= this.batchLimit) {
          void this.flush();
        }
      });
    return this.sending;
  };

  /**
   * Method used to send the logs to OIAnalytics: a batch of them, or all of them for the last send
   */
  sendOIALogs = async (timeout = SEND_TIMEOUT_MS, all = false): Promise<void> => {
    const url = getUrl(LOGS_OIANALYTICS_ENDPOINT, this.options.registrationSettings.host, {
      useApiGateway: this.options.registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: this.options.registrationSettings.apiGatewayBaseEndpoint
    });
    const logs = all ? this.batchLogs.splice(0) : this.batchLogs.splice(0, this.batchLimit);
    if (this.droppedLogs > 0) {
      console.error(`${this.droppedLogs} logs were not sent to OIAnalytics: it did not take them as fast as they came`);
      this.droppedLogs = 0;
    }
    const dataBuffer = JSON.stringify(logs);

    const registrationSettings = this.currentRegistrationSettings();

    try {
      // the proxy validates the certificate of an https:// proxy against the trusted certificates of the store
      const httpOptions = await buildHttpOptions('POST', true, registrationSettings, null, timeout, this.trustStore);
      httpOptions.body = dataBuffer;
      (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
      // the certificate of OIAnalytics is validated as the registration validates it, the certificates revoked in the store
      // being refused whatever the validation
      httpOptions.tls = resolveTlsTrust(
        getTrustedCertificate(registrationSettings, null, certificateId => this.trustStore.getTrustedCertificate(certificateId)),
        this.trustStore
      );
      const response = await HTTPRequest(url, httpOptions);
      if (response.statusCode !== 200 && response.statusCode !== 201 && response.statusCode !== 204) {
        if (response.statusCode === 401) {
          console.error(`OIAnalytics authentication error on ${url}: ${response.statusCode} - ${await readErrorBody(response)}`);
        } else {
          console.error(`OIAnalytics fetch error on ${url}: ${response.statusCode} - ${response.statusCode} with payload ${dataBuffer}`);
          // Drain the response body so undici can return the connection to its pool.
          await response.body.dump();
        }
      } else {
        // Drain the response body so undici can return the connection to its pool.
        await response.body.dump();
      }
    } catch (error) {
      console.error(`Error when sending logs to ${url}. ${error}`);
    }
  };

  /**
   * Store the log in the batch log array and send the batch if it is full, without waiting for the request: the logs
   * keep being read meanwhile
   */
  addLogs = (log: PinoLog): void => {
    if (this.stopping) return;
    this.batchLogs.push({
      timestamp: log.time,
      level: LEVEL_FORMAT[log.level],
      scopeType: SCOPE_TYPE_FORMAT[log.scopeType],
      scopeId: log.scopeId || null,
      scopeName: log.scopeName || null,
      itemId: log.itemId || null,
      itemName: log.itemName || null,
      groupId: log.groupId || null,
      groupName: log.groupName || null,
      message: log.msg
    });
    if (this.batchLogs.length > MAX_BUFFERED_LOGS) {
      // Dropped a batch at a time: shifting a large array for every log would cost more than the logs themselves
      this.droppedLogs += this.batchLogs.splice(0, this.batchLimit).length;
    }
    if (this.batchLogs.length >= this.batchLimit) {
      void this.flush();
    }
  };

  /**
   * The registration settings with the access token currently stored: the main thread renews it while the transport runs
   */
  private currentRegistrationSettings(): OIAnalyticsRegistration {
    return { ...this.options.registrationSettings, token: this.selectToken.get()?.token ?? null };
  }

  /**
   * Clear timeout and interval and send last logs before closing the transport
   */
  end = async (): Promise<void> => {
    this.stopping = true;
    if (this.sendOIALogsInterval) {
      clearInterval(this.sendOIALogsInterval);
      this.sendOIALogsInterval = null;
    }
    // The rest is sent along with the batch being sent, if any. Both read oibus.db (trusted and revoked certificates) after
    // they start: it is closed once they are done, or after FINAL_SEND_TIMEOUT_MS (the batch being sent has a 30 s timeout)
    const sends: Array<Promise<void>> = [];
    if (this.sending) {
      sends.push(this.sending);
    }
    if (this.batchLogs.length > 0) {
      sends.push(
        this.sendOIALogs(FINAL_SEND_TIMEOUT_MS, true).catch((error: unknown) =>
          console.error(`Error when sending the last logs to OIAnalytics. ${error}`)
        )
      );
    }
    let timeout: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        Promise.allSettled(sends),
        new Promise<void>(resolve => {
          timeout = setTimeout(resolve, FINAL_SEND_TIMEOUT_MS);
          timeout.unref();
        })
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
      this.configDatabase.close();
    }
  };
}

const createTransport = (opts: OIAnalyticsOptions) => {
  const oianalyticsTransport = new OianalyticsTransport(opts);
  encryptionService.init(opts.cryptoSettings);
  return build(
    async source => {
      for await (const log of source) {
        oianalyticsTransport.addLogs(log);
      }
    },
    {
      close: async () => {
        await oianalyticsTransport.end();
      }
    }
  );
};

export default createTransport;
