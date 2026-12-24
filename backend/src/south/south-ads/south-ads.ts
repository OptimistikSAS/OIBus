import type { AdsDataType, AdsSymbol } from 'ads-client';
import { Client } from 'ads-client';
import type { AdsEnumInfoEntry } from 'ads-client/dist/types/ads-protocol-types';
import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthADSItemSettings, SouthADSSettings, SouthItemSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { getErrorMessage, workUnitLogCtx } from '../../service/utils';
import SouthConnector from '../south-connector';
import type { SouthDirectQuery } from '../south-interface';

interface ADSOptions {
  targetAmsNetId: string;
  targetAdsPort: number;
  localAmsNetId?: string;
  localAdsPort?: number;
  routerAddress?: string;
  routerTcpPort?: number;
  autoReconnect: boolean;
}

const isNotConnectedError = (error: unknown): boolean => getErrorMessage(error).includes('Client is not connected');

/**
 * Class SouthADS - Provides instruction for TwinCAT ADS client connection
 */
export default class SouthADS extends SouthConnector<SouthADSSettings, SouthADSItemSettings> implements SouthDirectQuery {
  private static readonly BATCH_SIZE = 500;

  private client: Client | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;
  private symbolCache = new Map<string, { symbol: AdsSymbol; dataType: AdsDataType }>();
  // Addresses the symbol table of the PLC does not have (an unknown variable, an array element...): the whole table, which can
  // be large, is not retrieved again for them as long as the connection lasts
  private addressesNotInSymbolTable = new Set<string>();

  constructor(
    connector: SouthConnectorEntity<SouthADSSettings, SouthADSItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  /**
   * Parse received values to convert them in points before sending them to the Cache.
   * The type is the one ads-client resolved: the type of the elements for an array, and the base type (INT...) for an enum, at
   * every level of a structure. So arrays and enums are recognized before looking at the type.
   */
  parseValues(
    itemName: string,
    dataType: string,
    valueToParse: unknown,
    timestamp: Instant,
    subItems: Array<AdsDataType> = [],
    enumInfo: Array<AdsEnumInfoEntry> = []
  ): Array<OIBusPointRecord> {
    if (Array.isArray(valueToParse)) {
      // A matrix is an array of arrays
      return valueToParse.flatMap((element: unknown, index: number) =>
        this.parseValues(`${itemName}.${index}`, dataType, element, timestamp, subItems, enumInfo)
      );
    }

    if (enumInfo.length > 0) {
      const { name, value } = valueToParse as { name: string; value: number | bigint };
      // ads-client gives an empty name to a value which is not declared in the enum: its number is sent instead
      return [{ pointId: itemName, timestamp, value: (this.connector.settings.enumAsText === 'text' && name) || value.toString() }];
    }

    let valueToAdd: string | null = null;
    /**
     * Source of the following data types:
     * https://infosys.beckhoff.com/english.php?content=../content/1033/tcplccontrol/html/tcplcctrl_plc_data_types_overview.htm&id
     * Used by TwinCAT PLC Control
     */
    switch (dataType) {
      case 'BOOL':
        if (this.connector.settings.boolAsText === 'text') {
          valueToAdd = JSON.stringify(valueToParse);
        } else {
          valueToAdd = valueToParse ? '1' : '0';
        }
        break;
      case 'BYTE':
      case 'WORD':
      case 'DWORD':
      case 'SINT':
      case 'USINT':
      case 'INT':
      case 'UINT':
      case 'DINT':
      case 'UDINT':
      case 'TIME': // TIME and TIME_OF_DAY are parsed as numbers
      case 'TIME_OF_DAY':
        valueToAdd = JSON.stringify(parseInt(valueToParse as string, 10));
        break;
      case 'LINT':
      case 'ULINT':
      case 'LWORD':
      case 'LTIME': // In nanoseconds, while TIME is in milliseconds
        // ads-client returns the 64-bit integers as BigInt: a number would only keep the digits up to 2^53
        valueToAdd = (valueToParse as bigint).toString();
        break;
      case 'REAL':
      case 'LREAL':
        valueToAdd = JSON.stringify(parseFloat(valueToParse as string));
        break;
      case 'STRING':
      case dataType.match(/^STRING\([0-9]*\)$/)?.input: // Example: STRING(35)
        valueToAdd = valueToParse as string;
        break;
      case 'DATE':
      case 'DATE_AND_TIME':
        valueToAdd = (valueToParse as Date).toISOString();
        break;
      default:
        if (subItems.length > 0) {
          // It is an ADS structure object (as json)
          const structure = this.connector.settings.structureFiltering!.find(
            (element: { name: string; fields: string }) => element.name === dataType
          );
          if (structure) {
            return subItems
              .filter(item => structure.fields === '*' || structure.fields.split(',').includes(item.name))
              .flatMap(subItem =>
                this.parseValues(
                  `${itemName}.${subItem.name}`,
                  subItem.type,
                  (valueToParse as Record<string, unknown>)[subItem.name],
                  timestamp,
                  subItem.subItems,
                  subItem.enumInfos
                )
              );
          }
          this.logger.debug(
            `Data Structure ${dataType} not parsed for data ${itemName}. To parse it, please specify it in the connector settings`
          );
        } else {
          // JSON.stringify throws on a BigInt
          const value = JSON.stringify(valueToParse, (_key, element) => (typeof element === 'bigint' ? element.toString() : element));
          this.logger.warn(`dataType ${dataType} not supported yet for point ${itemName}. Value was ${value}`);
        }
        break;
    }
    if (valueToAdd) {
      return [
        {
          pointId: itemName,
          timestamp,
          value: valueToAdd
        }
      ];
    }
    return [];
  }

  private async buildSymbolCache(
    items: Array<SouthConnectorItemEntity<SouthADSItemSettings>>,
    logCtx: Record<string, string>
  ): Promise<void> {
    const missing = items.filter(item => !this.symbolCache.has(item.settings.address));
    if (missing.length === 0) return;

    // Bulk lookup covers most items in one request
    const allSymbols = missing.some(item => !this.addressesNotInSymbolTable.has(item.settings.address))
      ? await this.client!.getSymbols()
      : {};
    const foundInBulk: Array<{ item: SouthConnectorItemEntity<SouthADSItemSettings>; symbol: AdsSymbol }> = [];
    const notInBulk: Array<SouthConnectorItemEntity<SouthADSItemSettings>> = [];
    for (const item of missing) {
      const symbol = allSymbols[item.settings.address.toLowerCase()];
      if (symbol) {
        foundInBulk.push({ item, symbol });
      } else {
        notInBulk.push(item);
        this.addressesNotInSymbolTable.add(item.settings.address);
      }
    }

    // Per-item fallback for addresses the bulk table doesn't list individually
    // (e.g. array-indexed paths like "BDE.BDEs[1].EC1000.OK")
    const perItemResolved = (
      await Promise.all(
        notInBulk.map(async item => {
          try {
            return { item, symbol: await this.client!.getSymbol(item.settings.address) };
          } catch {
            this.logger.warn(logCtx, `Symbol "${item.settings.address}" not found on PLC, item "${item.name}" will be skipped`);
            return null;
          }
        })
      )
    ).filter((r): r is { item: SouthConnectorItemEntity<SouthADSItemSettings>; symbol: AdsSymbol } => r !== null);

    const allResolved = [...foundInBulk, ...perItemResolved];

    // Deduplicate types and fetch all at once
    const uniqueTypes = [...new Set(allResolved.map(r => r.symbol.type))];
    const resolvedTypes = await Promise.all(uniqueTypes.map(type => this.client!.getDataType(type)));
    const typeMap = new Map(uniqueTypes.map((type, i) => [type, resolvedTypes[i]]));

    for (const { item, symbol } of allResolved) {
      this.symbolCache.set(item.settings.address, { symbol, dataType: typeMap.get(symbol.type)! });
    }
    this.logger.debug(logCtx, `Symbol cache: ${this.symbolCache.size}/${items.length} symbols resolved`);
  }

  async directQuery(items: Array<SouthConnectorItemEntity<SouthADSItemSettings>>): Promise<OIBusPointRecord | null> {
    const logCtx = workUnitLogCtx(items);
    // Values are collected paired with the item that produced them, and grouped per top-level item
    // (a struct/array item parses into several point records) since caching-strategy filtering below
    // treats each top-level item as a single caching unit rather than filtering sub-fields separately.
    const valuePairs: Array<{ item: SouthConnectorItemEntity<SouthADSItemSettings>; values: Array<OIBusPointRecord> }> = [];
    // An item which cannot be read or converted (an unknown symbol...) must not prevent the values of the others from being sent
    const failures: Array<{ item: SouthConnectorItemEntity<SouthADSItemSettings>; error: unknown }> = [];
    const readItem = async (item: SouthConnectorItemEntity<SouthADSItemSettings>, read: () => Promise<Array<OIBusPointRecord>>) => {
      try {
        return { item, values: await read() };
      } catch (error: unknown) {
        if (isNotConnectedError(error) || this.isRunAbandoned()) throw error;
        failures.push({ item, error });
        return { item, values: [] };
      }
    };
    try {
      await this.buildSymbolCache(items, logCtx);

      const timestamp = DateTime.now().toUTC().toISO()!;
      const startRequest = DateTime.now();

      const cachedItems = items.filter(item => this.symbolCache.has(item.settings.address));
      const uncachedItems = items.filter(item => !this.symbolCache.has(item.settings.address));

      for (let offset = 0; offset < cachedItems.length; offset += SouthADS.BATCH_SIZE) {
        const chunk = cachedItems.slice(offset, offset + SouthADS.BATCH_SIZE);
        const commands = chunk.map(item => {
          const { symbol } = this.symbolCache.get(item.settings.address)!;
          return { indexGroup: symbol.indexGroup, indexOffset: symbol.indexOffset, size: symbol.size };
        });

        const results = await this.client!.readRawMulti(commands);

        const converted = await Promise.all(
          results.map((result, i) => {
            const item = chunk[i];
            if (!result.success) {
              this.logger.error(logCtx, `Failed to read "${item.settings.address}" (${item.name}): ${result.errorStr}`);
              return { item, values: [] as Array<OIBusPointRecord> };
            }
            const { symbol, dataType } = this.symbolCache.get(item.settings.address)!;
            return readItem(item, async () => {
              // The attributes of the symbol tell the encoding of a string
              const value = await this.client!.convertFromRaw(result.value!, dataType, symbol.attributes);
              return this.parseItemValue(item, dataType, value, timestamp);
            });
          })
        );
        valuePairs.push(...converted);
      }

      const uncachedResults = await Promise.all(uncachedItems.map(item => readItem(item, () => this.readAdsSymbol(item, timestamp))));
      if (failures.length === items.length) {
        throw failures[0].error;
      }
      for (const { item, error } of failures) {
        this.logger.error(logCtx, `Failed to read "${item.settings.address}" (${item.name}): ${getErrorMessage(error)}`);
      }
      valuePairs.push(...uncachedResults);

      const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
      this.logger.debug(logCtx, `Requested ${items.length} items in ${requestDuration} ms`);

      // Decide per item whether the newly parsed value(s) should be cached, based on the item's
      // (already group-resolved) caching strategy. A struct/array item's parsed sub-values are
      // compared/cached as one unit (the array of each sub-value), not filtered individually.
      const cachedPairs = this.applyCachingStrategy(
        valuePairs.filter(pair => pair.values.length > 0),
        ({ item, values }) => ({ item, value: values.map(v => v.value), timestamp })
      );

      await this.addContent(
        { type: 'record-list', content: cachedPairs.flatMap(pair => pair.values) },
        startRequest.toUTC().toISO(),
        cachedPairs.map(pair => pair.item)
      );
    } catch (error: unknown) {
      if (isNotConnectedError(error) && !this.isRunAbandoned()) {
        // This branch handles the error itself (reconnect scheduled) rather than rethrowing, so —
        // unlike other errors here, which the base class logs generically via its own runTask()
        // catch — this is the only place this failure gets logged at all.
        this.logger.error(logCtx, `ADS client disconnected while reading ${items.length} item(s). Reconnecting`);
        await this.disconnect();
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      } else {
        throw error;
      }
    }
    const allValues = valuePairs.flatMap(pair => pair.values);
    return allValues.length > 0 ? allValues[allValues.length - 1] : null;
  }

  async readAdsSymbol(
    item: SouthConnectorItemEntity<SouthADSItemSettings>,
    timestamp: Instant,
    client: Client = this.client!
  ): Promise<Array<OIBusPointRecord>> {
    const result = await client.readValue(item.settings.address);

    return this.parseItemValue(item, result.dataType, result.value, timestamp);
  }

  private parseItemValue(
    item: SouthConnectorItemEntity<SouthADSItemSettings>,
    dataType: AdsDataType,
    value: unknown,
    timestamp: Instant
  ): Array<OIBusPointRecord> {
    return this.parseValues(
      `${this.connector.settings.plcName ?? ''}${item.name}`,
      dataType.type,
      value,
      timestamp,
      dataType.subItems,
      dataType.enumInfos
    );
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthADSItemSettings>,
    _testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    // Reuse the already-connected live client when this instance is live and connected, instead of
    // opening a second one on top of it. This.client (the connector's persistent connection) must
    // never be mutated or closed from here — some ADS/TwinCAT routers also cap concurrent client
    // connections, so reusing avoids exceeding that cap while the connector is running.
    const reusingLiveClient = this.client !== null;
    let client: Client | undefined = this.client ?? undefined;
    let connectionDuration = 0;
    try {
      if (!client) {
        const options = this.createConnectionOptions();
        client = new Client(options);
        const connectStart = DateTime.now().toMillis();
        try {
          await client.connect();
        } catch (error: unknown) {
          throw new Error(`Unable to connect. ${getErrorMessage(error)}`);
        }
        connectionDuration = DateTime.now().toMillis() - connectStart;
      }
      const queryStart = DateTime.now().toMillis();
      const dataValues: Array<OIBusPointRecord> = await this.readAdsSymbol(item, DateTime.now().toUTC().toISO()!, client);
      const queryDuration = DateTime.now().toMillis() - queryStart;
      return {
        result: {
          type: 'record-list',
          content: dataValues
        },
        connectionDuration,
        queryDuration
      };
    } finally {
      if (client && !reusingLiveClient) {
        await this.closeLocalAdsClient(client);
      }
    }
  }

  createConnectionOptions(): ADSOptions {
    const options: ADSOptions = {
      targetAmsNetId: this.connector.settings.netId, // example: 192.168.1.120.1.1
      targetAdsPort: this.connector.settings.port, // example: 851
      autoReconnect: false
    };
    if (this.connector.settings.clientAmsNetId) {
      // needs to match a route declared in PLC StaticRoutes.xml file. Example: 10.211.55.2.1.1
      options.localAmsNetId = this.connector.settings.clientAmsNetId;
    }
    if (this.connector.settings.clientAdsPort) {
      // should be an unused port. Example: 32750
      options.localAdsPort = this.connector.settings.clientAdsPort;
    }
    if (this.connector.settings.routerAddress) {
      // distant address of the PLC. Example: 10.211.55.3
      options.routerAddress = this.connector.settings.routerAddress;
    }
    if (this.connector.settings.routerTcpPort) {
      // port of the Ams router (must be open on the PLC). Example : 48898 (which is default)
      options.routerTcpPort = this.connector.settings.routerTcpPort;
    }
    return options;
  }
  /**
   * Initiates a connection to the right netId and port.
   */
  async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    try {
      const options = this.createConnectionOptions();
      this.logger.debug(`Connecting to ADS Client with options ${JSON.stringify(options)}`);

      this.client = new Client(options);
      const connectStart = DateTime.now().toMillis();
      const result = await this.client.connect();
      const connectDuration = DateTime.now().toMillis() - connectStart;
      this.logger.info(
        `Connected to the ${result.targetAmsNetId} with local AmsNetId ${result.localAmsNetId} and local port ${result.localAdsPort} in ${connectDuration} ms`
      );
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(`ADS connect error: ${getErrorMessage(error)}`);
      await this.disconnect();
      if (!this.disconnecting && this.connector.enabled && !this.reconnectTimeout) {
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    // Reuse the already-connected live client when this instance is live and connected, instead of
    // opening a second one on top of it. This.client (the connector's persistent connection) must
    // never be mutated or closed from here — some ADS/TwinCAT routers also cap concurrent client
    // connections, so reusing avoids exceeding that cap while the connector is running.
    const reusingLiveClient = this.client !== null;
    let client: Client | undefined = this.client ?? undefined;
    try {
      if (!client) {
        const options = this.createConnectionOptions();
        client = new Client(options);
        await client.connect();
      }
      const [deviceInfo, state] = await Promise.all([client.readDeviceInfo(), client.readState()]);
      return {
        items: [
          { key: 'Device name', value: deviceInfo.deviceName },
          { key: 'Firmware version', value: `${deviceInfo.majorVersion}.${deviceInfo.minorVersion}.${deviceInfo.versionBuild}` },
          { key: 'ADS state', value: state.adsStateStr ?? String(state.adsState) },
          { key: 'Device state', value: String(state.deviceState) }
        ]
      };
    } finally {
      if (client && !reusingLiveClient) {
        await this.closeLocalAdsClient(client);
      }
    }
  }

  /**
   * Close a local ADS client created for testConnection()/testItem(). This is separate from
   * disconnectAdsClient()/disconnect() which operate on the connector's persistent this.client —
   * it must never touch this.client or this.reconnectTimeout.
   */
  private async closeLocalAdsClient(client: Client): Promise<void> {
    if (!client.connection.connected) return;
    try {
      await client.disconnect();
    } catch (error) {
      this.logger.error(`ADS test client disconnect error. ${error}`);
    }
  }

  /**
   * Disconnect the ADS Client
   */
  disconnectAdsClient(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.client.connection.connected) {
        resolve();
      } else {
        this.client
          .disconnect()
          .then(() => resolve())
          .catch((error: Error) => reject(error));
      }
    });
  }

  /**
   * Close the connection
   */
  async disconnect(): Promise<void> {
    this.symbolCache.clear();
    this.addressesNotInSymbolTable.clear();
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.client) {
      const disconnectStart = DateTime.now().toMillis();
      try {
        await this.disconnectAdsClient();
        this.logger.info(
          `ADS client disconnected from ${this.connector.settings.netId}:${this.connector.settings.port} in ${DateTime.now().toMillis() - disconnectStart} ms`
        );
      } catch (error) {
        this.logger.error(`ADS disconnect error: ${getErrorMessage(error)}`);
      }
      this.client = null;
    }
    await super.disconnect();
    this.disconnecting = false;
  }
}
