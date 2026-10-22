import { DateTime } from 'luxon';

import { OIBusContent, OIBusTimeValue } from '../../../shared/model/common/content.model';
import { Instant } from '../../../shared/model/common/types';
import {
  SouthItemSettings,
  SouthOIAnalyticsItemSettings,
  SouthOIAnalyticsSettings
} from '../../../shared/model/connector/south-settings.model';
import { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import SouthCacheRepository from '../../repository/cache/south-cache.repository';
import CertificateRepository from '../../repository/config/certificate.repository';
import OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import { HTTPRequest } from '../../service/http-request.utils';
import {
  formatInstant,
  formatQueryParams,
  generateCsvContent,
  generateFilenameForSerialization,
  persistResults,
  workUnitLogCtx
} from '../../service/utils';
import { buildHttpOptions, getHost, getUrl, OIATimeValues, parseData, testOIAnalyticsConnection } from '../../service/utils-oianalytics';
import SouthConnector from '../south-connector';
import { SouthHistoryQuery } from '../south-interface';

/**
 * Class SouthOIAnalytics - Retrieve data from OIAnalytics REST API
 */
export default class SouthOIAnalytics
  extends SouthConnector<SouthOIAnalyticsSettings, SouthOIAnalyticsItemSettings>
  implements SouthHistoryQuery
{
  constructor(
    connector: SouthConnectorEntity<SouthOIAnalyticsSettings, SouthOIAnalyticsItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string,
    private readonly certificateRepository: CertificateRepository,
    private readonly oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    await testOIAnalyticsConnection(
      this.connector.settings.useOiaModule,
      registrationSettings,
      this.connector.settings.specificSettings,
      this.connector.settings.timeout * 1000,
      this.certificateRepository,
      false
    );
    return { items: [] };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthOIAnalyticsItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;
    const queryStart = DateTime.now().toMillis();
    const result: Array<OIATimeValues> = await this.queryData(item, startTime, endTime);
    const queryDuration = DateTime.now().toMillis() - queryStart;
    const { formattedResult } = parseData(result);
    // The values are sent as a CSV file: test with the same content
    const filePath = generateFilenameForSerialization(this.tmpFolder, item.settings.serialization.filename, this.connector.name, item.name);
    return {
      result: {
        type: 'any',
        filePath,
        content: generateCsvContent(this.toRows(item, formattedResult), item.settings.serialization.delimiter)
      },
      // No separate connection step in testItem() for this connector — the call above does
      // connect + query together, so connectionDuration stays 0 and queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration
    };
  }

  /**
   * Retrieve result from a REST API write them into a CSV file and send it to the Engine.
   */
  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthOIAnalyticsItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const item = items[0];
    const logCtx = workUnitLogCtx(items);
    const startRequest = DateTime.now();
    const result: Array<OIATimeValues> = await this.queryData(item, startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    const { formattedResult, maxInstant } = parseData(result);

    if (formattedResult.length > 0) {
      this.logger.info(logCtx, `Found ${formattedResult.length} results in ${requestDuration} ms`);
      await persistResults(
        this.toRows(item, formattedResult),
        item.settings.serialization,
        this.connector.name,
        item,
        startRequest.toUTC().toISO(),
        this.tmpFolder,
        this.addContent.bind(this),
        this.logger
      );
    } else {
      this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
    }

    return { trackedInstant: maxInstant, value: formattedResult.length > 0 ? formattedResult[formattedResult.length - 1] : null };
  }

  /**
   * One CSV column per field: the value and unit are nested in `data`, and the timestamp follows the output settings
   */
  private toRows(item: SouthConnectorItemEntity<SouthOIAnalyticsItemSettings>, values: Array<OIBusTimeValue>) {
    return values.map(({ pointId, timestamp, data }) => ({
      pointId,
      timestamp: formatInstant(timestamp, {
        type: 'string',
        format: item.settings.serialization.outputTimestampFormat,
        timezone: item.settings.serialization.outputTimezone,
        locale: 'en-En'
      }),
      value: data.value,
      unit: data.unit
    }));
  }

  async queryData(
    item: SouthConnectorItemEntity<SouthOIAnalyticsItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<OIATimeValues>> {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    const httpOptions = await buildHttpOptions(
      'GET',
      this.connector.settings.useOiaModule,
      registrationSettings,
      this.connector.settings.specificSettings,
      this.connector.settings.timeout * 1000,
      this.certificateRepository
    );
    httpOptions.query = formatQueryParams(startTime, endTime, item.settings.queryParams);
    const url = getUrl(
      item.settings.endpoint,
      getHost(this.connector.settings.useOiaModule, registrationSettings, this.connector.settings.specificSettings),
      { useApiGateway: registrationSettings.useApiGateway, apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint }
    );
    this.logger.info(workUnitLogCtx([item]), `Requesting data from URL "${url}" and query params "${JSON.stringify(httpOptions.query)}"`);
    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`HTTP request failed with status code ${response.statusCode} and message: ${await readErrorBody(response)}`);
    }
    return response.body.json() as unknown as Array<OIATimeValues>;
  }
}
