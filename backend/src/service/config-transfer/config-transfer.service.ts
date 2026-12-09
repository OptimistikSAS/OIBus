import { DateTime } from 'luxon';

import type { ConfigExportDTO } from '../../../shared/model/oia/config-transfer.model';

import type EngineRepository from '../../repository/config/engine.repository';
import type OIAnalyticsRegistrationService from '../oia/oianalytics-registration.service';
import type ConfigTransferBuilderService from './config-transfer-builder.service';

/**
 * Wraps `ConfigTransferBuilderService` to produce the versioned, downloadable export used by the config
 * export/import feature: the same DTOs OIBus sends to OIAnalytics, under a version stamp. Has no
 * OIAnalytics connectivity of its own.
 */
export default class ConfigTransferService {
  private configTransferBuilderService: ConfigTransferBuilderService;
  private engineRepository: EngineRepository;
  private oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;

  constructor(
    configTransferBuilderService: ConfigTransferBuilderService,
    engineRepository: EngineRepository,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService
  ) {
    this.configTransferBuilderService = configTransferBuilderService;
    this.engineRepository = engineRepository;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
  }

  exportConfiguration(): ConfigExportDTO {
    const engine = this.engineRepository.get()!;
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    return {
      oibusVersion: engine.version,
      exportedAt: DateTime.now().toUTC().toISO()!,
      config: {
        ...this.configTransferBuilderService.buildFullConfiguration(registration),
        ...this.configTransferBuilderService.buildHistoryQueriesConfiguration()
      }
    };
  }
}
