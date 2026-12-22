import fs from 'node:fs/promises';
import path from 'node:path';
import type { TestContext } from 'node:test';

import type { NorthConnectorCommandDTO, NorthConnectorDTO } from '../../shared/model/api/north-connector.model';
import type { ScanModeDTO } from '../../shared/model/api/scan-mode.model';
import type {
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandTypedDTO
} from '../../shared/model/api/south-connector.model';
import type { StandardTransformerDTO, TransformerDTO, TransformerSourceCommandDTO } from '../../shared/model/api/transformer.model';
import type {
  TransformerFileToFileSettings,
  TransformerRecordListToFileSettings
} from '../../shared/model/connector/transformer-settings.model';

import FileOutput from './file-output';

/** The environment variables `run.ts` gives the test files, about the OIBus it started */
export const URL_VARIABLE = 'OIBUS_INTEGRATION_URL';
export const TOKEN_VARIABLE = 'OIBUS_INTEGRATION_TOKEN';
export const OUTPUT_VARIABLE = 'OIBUS_INTEGRATION_OUTPUT';

const readVariable = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set: run the integration tests with "pnpm run test:integration"`);
  }
  return value;
};

/** The fields common to every connector command: a test only gives its name, type, settings (and items) */
type NorthCommand = Pick<NorthConnectorCommandDTO, 'type' | 'settings'>;
type SouthCommand = Pick<SouthConnectorCommandDTO, 'type' | 'settings' | 'items' | 'serverTrust'>;

const EVERY_SECOND = 'Every second';
export const SUBSCRIPTION = 'Subscription';

/** An item read every second (or on subscription), without history settings nor caching strategy */
export const southItem = <S>(name: string, settings: S, scanModeName = EVERY_SECOND): SouthConnectorItemCommandTypedDTO<S> => ({
  id: null,
  enabled: true,
  name,
  description: null,
  settings,
  scanModeId: null,
  scanModeName,
  groupId: null,
  groupName: null,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: null,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: null,
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null
});

/** A connector which cannot be stopped fails its test, instead of blocking it */
const REQUEST_TIMEOUT = 15_000;

/** The records as OIBus holds them, in a JSON file per content */
const RECORDS_AS_JSON: TransformerRecordListToFileSettings = {
  output: { fileType: 'json', encoding: 'UTF_8', compression: false },
  filename: '@ConnectorName-@ItemName-@CurrentDate.json',
  fields: [],
  keepOtherFields: true
};

/** The files as they were retrieved, under their own name */
const FILES_AS_THEY_ARE: TransformerFileToFileSettings = {
  input: { fileType: 'other' },
  filename: '@SourceFilename@SourceExtension',
  compression: false
};

/**
 * Configures the OIBus started by `run.ts`, only through its public API. What a test creates is named after the test and
 * deleted at its end, so that the test files, running at the same time, do not see each other.
 */
export default class OIBusClient {
  private readonly url = readVariable(URL_VARIABLE);
  private readonly token = readVariable(TOKEN_VARIABLE);
  private readonly outputFolder = readVariable(OUTPUT_VARIABLE);
  private readonly test: TestContext;

  constructor(test: TestContext) {
    this.test = test;
  }

  async request<T = void>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.url}${route}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${route} answered ${response.status}: ${text}`);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Creates a South connector, stopped: start it once the North connectors taking its data are created */
  async createSouth(name: string, command: SouthCommand): Promise<SouthConnectorDTO> {
    const south = await this.request<SouthConnectorDTO>('POST', '/api/south', {
      name,
      description: this.test.name,
      enabled: false,
      groups: [],
      configurationWorkflows: [],
      ...command
    });
    this.test.after(() => this.request('DELETE', `/api/south/${south.id}`));
    return south;
  }

  async startSouth(south: SouthConnectorDTO): Promise<void> {
    await this.request('POST', `/api/south/${south.id}/start`);
  }

  /** Creates and starts a North connector sending what the transformer gives it as soon as it has it */
  async createNorth(
    name: string,
    command: NorthCommand,
    source: TransformerSourceCommandDTO,
    transformerName: string,
    transformerOptions: object
  ): Promise<NorthConnectorDTO> {
    const [scanModes, transformers] = await Promise.all([
      this.request<Array<ScanModeDTO>>('GET', '/api/scan-modes'),
      this.request<Array<TransformerDTO>>('GET', '/api/transformers/list')
    ]);
    const scanMode = scanModes.find(element => element.name === EVERY_SECOND);
    const transformer = transformers.find(
      (element): element is StandardTransformerDTO => element.type === 'standard' && element.functionName === transformerName
    );
    if (!scanMode || !transformer) {
      throw new Error(`No scan mode "${EVERY_SECOND}" or no transformer "${transformerName}"`);
    }
    const north = await this.request<NorthConnectorDTO>('POST', '/api/north', {
      name,
      description: this.test.name,
      enabled: true,
      caching: {
        trigger: { scanModeId: scanMode.id, scanModeName: null, numberOfElements: 1, numberOfFiles: 1 },
        throttling: { runMinDelay: 100, maxSize: 0, maxNumberOfElements: 0, maxQueuedContents: 1000, maxQueuedContentSize: 100 },
        error: { retryInterval: 1000, retryCount: 1, retentionDuration: 0, maxSize: 0 },
        archive: { enabled: false, retentionDuration: 0, maxSize: 0 }
      },
      transformers: [{ id: '', source, transformerId: transformer.id, options: transformerOptions }],
      ...command
    });
    this.test.after(() => this.request('DELETE', `/api/north/${north.id}`));
    return north;
  }

  /**
   * Creates a North File Writer receiving everything a South connector sends: a record-list as JSON files, a file as it is
   * @param content what the South connector sends
   */
  async writeToFiles(south: SouthConnectorDTO, content: 'record-list' | 'file'): Promise<FileOutput> {
    const folder = path.join(this.outputFolder, south.id);
    await fs.mkdir(folder, { recursive: true });
    await this.createNorth(
      `${south.name} to files`,
      { type: 'file-writer', settings: { outputFolder: folder } },
      { type: 'south', southId: south.id, items: [] },
      content === 'file' ? 'file-to-file' : 'record-list-to-file',
      content === 'file' ? FILES_AS_THEY_ARE : RECORDS_AS_JSON
    );
    return new FileOutput(folder);
  }
}
