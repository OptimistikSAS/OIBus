import path from 'node:path';
import util from 'node:util';

import { LogLevel, setDebugLogger, setErrorLogger, setLogLevel, setTraceLogger, setWarningLogger } from 'node-opcua-debug';
import pino from 'pino';

import type { ScopeType } from '../../../shared/model/domain/logs.model';

import type { EngineSettings } from '../../model/engine.model';
import type { ILogger } from '../../model/logger.model';
import type { LogCountsPeriod } from '../../model/metrics-history.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import { encryptionService } from '../encryption.service';
import { LOKI_IN_CLEAR_WARNING, sendsLokiCredentialsInClear } from '../utils-clear-text';
import FileCleanupService from './file-cleanup.service';

const LOG_DB_NAME = 'logs.db';

/** The warnings and errors logged by a scope (scopeId is empty for the internal scopes logging without an id) */
export type LogCounts = Omit<LogCountsPeriod, 'periodStart'>;
const LOG_FILE_NAME = 'journal.log';

/**
 * Compute the most-verbose (lowest-numeric) level across the enabled transports.
 *
 * Why this matters: pino's parent-level filter runs BEFORE dispatch to transports.
 * If the parent is at `'trace'`, every `logger.trace(...)` and
 * `logger.debug(...)` call goes through pino's internal formatting + transport
 * dispatch — even when no transport actually accepts those levels. By setting the
 * parent to the most-verbose level any transport requests, pino can short-circuit
 * calls above that level cheaply.
 *
 * Note: JavaScript still evaluates template-literal args at the call site before
 * pino sees them, so very hot call sites should ALSO use `logger.isLevelEnabled(...)`
 * guards. This change only eliminates pino's internal cost, not arg evaluation.
 */
// Mirrors pino.levels.values. Hardcoded so this helper stays pure (no runtime
// dependency on pino's internals) and trivially testable.
const PINO_LEVEL_VALUES: Record<string, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60
};

const computeParentLevel = (targets: ReadonlyArray<{ level: string }>): pino.LevelWithSilent => {
  let minValue = Number.POSITIVE_INFINITY;
  let minLevel: pino.LevelWithSilent = 'silent';
  for (const t of targets) {
    if (t.level === 'silent') continue;
    const v = PINO_LEVEL_VALUES[t.level];
    if (v !== undefined && v < minValue) {
      minValue = v;
      minLevel = t.level as pino.Level;
    }
  }
  return minLevel;
};

/**
 * Wraps a root pino logger and a fixed set of child bindings. The underlying pino
 * child is re-created on demand whenever the LoggerService restarts (i.e. rootLogger
 * reference changes). This means every ILogger handed out by LoggerService stays
 * valid across logger restarts without any manual setLogger() wiring.
 *
 * Log calls made while LoggerService is stopped (rootLogger === null) are silently
 * dropped — acceptable for the sub-second restart window.
 */
class LoggerProxy implements ILogger {
  private _rootRef: ILogger | null = null;
  private _pinoChild: ILogger | null = null;

  private readonly service: LoggerService;
  private readonly bindings: Record<string, unknown>;

  constructor(service: LoggerService, bindings: Record<string, unknown>) {
    this.service = service;
    this.bindings = bindings;
  }

  private get current(): ILogger | null {
    const root = this.service.rootLogger;
    if (this._rootRef !== root) {
      this._rootRef = root;
      this._pinoChild = root ? root.child(this.bindings) : null;
    }
    return this._pinoChild;
  }

  trace(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.current?.trace(obj, msg, ...args);
  }
  debug(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.current?.debug(obj, msg, ...args);
  }
  info(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.current?.info(obj, msg, ...args);
  }
  warn(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.service.countLog('warn', this.bindings);
    this.current?.warn(obj, msg, ...args);
  }
  error(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.service.countLog('error', this.bindings);
    this.current?.error(obj, msg, ...args);
  }
  fatal(obj: unknown, msg?: string, ...args: Array<unknown>): void {
    this.service.countLog('error', this.bindings);
    this.current?.fatal(obj, msg, ...args);
  }
  isLevelEnabled(level: string): boolean {
    return this.current?.isLevelEnabled(level) ?? false;
  }

  child(bindings: Record<string, unknown>, _options?: Record<string, unknown>): ILogger {
    // options (custom serializers etc.) are intentionally not forwarded — no callers use them in this codebase.
    return new LoggerProxy(this.service, { ...this.bindings, ...bindings });
  }
}

/**
 * Singleton service that manages the pino logger lifecycle.
 *
 * Five transports are supported:
 *  - Console
 *  - File
 *  - SQLite
 *  - Loki
 *  - Syslog (RFC 5424 over UDP/TCP via pino-syslog + pino-socket, or over TLS, RFC 5425)
 *
 * All ILogger instances returned by createChildLogger() are LoggerProxy objects
 * that automatically reconnect to the new pino root after a restart.
 */
class LoggerService {
  private _folder = '';
  private _configDatabasePath = '';
  private _rawLogger: pino.Logger | null = null;
  private _transport: ReturnType<typeof pino.transport> | null = null;
  private _stopInFlight: Promise<void> | null = null;
  fileCleanUpService: FileCleanupService | null = null;
  // Warnings and errors logged by each scope since the metrics history last took them (see takeLogCounts)
  private _logCounts = new Map<string, LogCounts>();

  // Stable proxy for the default 'internal' scope. Non-null from construction;
  // drops logs silently until start() is called.
  readonly logger: ILogger;

  constructor() {
    this.logger = new LoggerProxy(this, { scopeType: 'internal' });
  }

  /**
   * Called once at application startup to set the log folder, and the path of oibus.db (where the OIAnalytics
   * transport reads the current access token), before start().
   */
  init(folder: string, configDatabasePath: string): void {
    this._folder = folder;
    this._configDatabasePath = configDatabasePath;
  }

  /** The bare pino root instance. Read by LoggerProxy to (re-)create child loggers. */
  get rootLogger(): ILogger | null {
    return this._rawLogger;
  }

  /**
   * Run the appropriate pino log transports according to the configuration.
   * May be called multiple times (e.g. on settings change); callers must
   * await stop() before calling start() again to avoid duplicate transport workers.
   */
  async start(engineSettings: EngineSettings, registration: OIAnalyticsRegistration | null): Promise<void> {
    // The thread of the transports has its own certification authorities: the ones sending over TLS set them as they start
    const standardCertificateAuthorities = engineSettings.general.standardCertificateAuthorities;
    const targets = [];
    targets.push({
      target: 'pino-pretty',
      options: { colorize: true, singleLine: true },
      level: engineSettings.logger.console.level
    });

    targets.push({
      target: 'pino-roll',
      options: {
        file: path.resolve(this._folder, LOG_FILE_NAME),
        size: engineSettings.logger.file.maxFileSize
      },
      level: engineSettings.logger.file.level
    });

    targets.push({
      target: path.join(__dirname, './sqlite-transport.js'),
      options: {
        filename: path.resolve(this._folder, LOG_DB_NAME),
        retention: engineSettings.logger.database.retention
      },
      level: engineSettings.logger.database.level
    });

    if (registration && registration.status === 'REGISTERED' && engineSettings.logger.oia.level !== 'silent') {
      targets.push({
        target: path.join(__dirname, './oianalytics-transport.js'),
        options: {
          interval: engineSettings.logger.oia.interval,
          registrationSettings: registration,
          configDatabasePath: this._configDatabasePath,
          cryptoSettings: encryptionService.storedSettings,
          standardCertificateAuthorities
        },
        level: engineSettings.logger.oia.level
      });
    }

    const syslog = engineSettings.logger.syslog;
    if (syslog.host && syslog.level !== 'silent') {
      targets.push({
        target: path.join(__dirname, './syslog-transport.js'),
        options: {
          host: syslog.host,
          port: syslog.port,
          protocol: syslog.protocol,
          appName: engineSettings.general.name,
          // whatever the protocol: every transport sets the certification authorities of the thread they share, without the ones
          // revoked in the store of oibus.db
          standardCertificateAuthorities,
          configDatabasePath: this._configDatabasePath,
          // over TLS, the certificate of the syslog server is validated against the store of oibus.db, which also holds the
          // client certificate, whose private key is decrypted with the crypto settings
          ...(syslog.protocol === 'tls'
            ? {
                certificateValidation: syslog.certificateValidation,
                trustedCertificateId: syslog.trustedCertificateId,
                clientCertificateId: syslog.clientCertificateId,
                ...(syslog.clientCertificateId ? { cryptoSettings: encryptionService.storedSettings } : {})
              }
            : {})
        },
        level: syslog.level
      });
    }

    if (engineSettings.logger.loki.address && engineSettings.logger.loki.level !== 'silent') {
      try {
        const lokiPassword = engineSettings.logger.loki.password ? encryptionService.decryptText(engineSettings.logger.loki.password) : '';
        targets.push({
          // pino-loki, validating the certificate of an https:// Loki server against the store of oibus.db
          target: path.join(__dirname, './loki-transport.js'),
          options: {
            batching: { interval: engineSettings.logger.loki.interval, maxBufferSize: 50000 },
            host: engineSettings.logger.loki.address,
            basicAuth: { username: engineSettings.logger.loki.username, password: lokiPassword },
            labels: { name: engineSettings.general.name },
            configDatabasePath: this._configDatabasePath,
            certificateValidation: engineSettings.logger.loki.certificateValidation,
            trustedCertificateId: engineSettings.logger.loki.trustedCertificateId,
            standardCertificateAuthorities
          },
          level: engineSettings.logger.loki.level
        });
      } catch (error) {
        // In case of bad decryption, an error is triggered, so instead of leaving the process, the error will just be
        // logged in the console and loki won't be activated
        console.error(error);
      }
    }

    // Separate transport reference so stop() can flush and end the workers cleanly.
    const transport = pino.transport({ targets });
    // Without a listener, a worker failure (e.g. end() timing out on stop) is an unhandled 'error' event that kills OIBus
    transport.on('error', (error: Error) => console.error(`Logger transport error: ${error.message}`));
    this._transport = transport;
    this._rawLogger = pino(
      {
        base: undefined,
        // Most-verbose level across enabled transports. Cheap calls above this
        // level are short-circuited inside pino. See computeParentLevel jsdoc.
        level: computeParentLevel(targets),
        timestamp: pino.stdTimeFunctions.isoTime
      },
      transport
    );

    this.redirectNodeOpcuaLogs();

    if (sendsLokiCredentialsInClear(engineSettings.logger.loki)) {
      this.logger.warn(LOKI_IN_CLEAR_WARNING);
    }

    this.fileCleanUpService = new FileCleanupService(this._folder, this.logger, LOG_FILE_NAME, engineSettings.logger.file.numberOfFiles);
    await this.fileCleanUpService.start();
  }

  /**
   * Counts a warning or an error (fatal included) logged by a scope, whatever the level of the transports: they are
   * counted before pino filters them.
   */
  countLog(level: 'warn' | 'error', bindings: Record<string, unknown>): void {
    const scopeType = bindings.scopeType as ScopeType;
    const scopeId = (bindings.scopeId as string | undefined) ?? '';
    const key = `${scopeType}\0${scopeId}`;
    let counts = this._logCounts.get(key);
    if (!counts) {
      counts = { scopeType, scopeId, scopeName: null, warnCount: 0, errorCount: 0 };
      this._logCounts.set(key, counts);
    }
    counts.scopeName = (bindings.scopeName as string | undefined) ?? counts.scopeName;
    if (level === 'warn') {
      counts.warnCount += 1;
    } else {
      counts.errorCount += 1;
    }
  }

  /** Returns the warnings and errors logged by each scope since the previous call, and starts counting again */
  takeLogCounts(): Array<LogCounts> {
    const counts = [...this._logCounts.values()];
    this._logCounts = new Map();
    return counts;
  }

  /**
   * Create a child logger from the main logger already set up, with the appropriate scope (South, North, Engine...)
   *
   * Returns a LoggerProxy that auto-updates when the logger is restarted.
   */
  createChildLogger(scopeType: ScopeType, scopeId?: string, scopeName?: string): ILogger {
    return new LoggerProxy(this, { scopeType, scopeId, scopeName });
  }

  /**
   * Route node-opcua's internal logs (anything that goes through node-opcua-debug —
   * `make_debugLog`, `make_warningLog`, `make_errorLog`, `make_traceLog`) into our pino
   * logger. These hooks are global to the process; we reinstall them every time the
   * OIBus logger is (re)started so they always point at the current pino instance.
   */
  private redirectNodeOpcuaLogs(): void {
    // scopeType stays 'internal' (matches the existing ScopeType union) and the
    // 'node-opcua' marker lives in scopeName so downstream filters can pick it out.
    const opcuaLogger = this.logger.child({ scopeName: 'node-opcua' });
    // node-opcua passes printf-style arguments — util.format mirrors what console.* does.
    setDebugLogger((...args: Array<unknown>) => opcuaLogger.trace(util.format(...args)));
    setTraceLogger((...args: Array<unknown>) => opcuaLogger.trace(util.format(...args)));
    setWarningLogger((...args: Array<unknown>) => opcuaLogger.trace(util.format(...args)));
    setErrorLogger((...args: Array<unknown>) => opcuaLogger.trace(util.format(...args)));
    // Let pino do the level filtering. node-opcua's gate is set wide so we don't drop
    // events before pino sees them.
    setLogLevel(LogLevel.Debug);
  }

  /**
   * Flush pending log entries and end the transport worker threads, then release
   * all references so the old pino instance can be garbage-collected.
   *
   * Safe to call concurrently — a second call while a stop is in flight returns
   * the same promise rather than ending the transport twice.
   */
  stop(): Promise<void> {
    if (this._stopInFlight) return this._stopInFlight;
    this._stopInFlight = this._doStop().finally(() => {
      this._stopInFlight = null;
    });
    return this._stopInFlight;
  }

  private async _doStop(): Promise<void> {
    this.fileCleanUpService?.stop();
    this.fileCleanUpService = null;
    if (this._transport) {
      await new Promise<void>(resolve => {
        this._transport!.flush(_err => resolve());
      });
      this._transport.end();
    }
    this._rawLogger = null;
    this._transport = null;
  }
}

/**
 * The service of the application: imported where it is used, never passed as a parameter (a module is loaded once, so
 * this constant is the only instance)
 */
export const loggerService = new LoggerService();
export default LoggerService;
