import type { NextFunction, Request, Response } from 'express';

import type ApiTokenService from '../../service/api-token.service';
import type AuditService from '../../service/audit.service';
import type CertificateService from '../../service/certificate.service';
import type ConfigImportService from '../../service/config-transfer/config-import.service';
import type ConfigTransferService from '../../service/config-transfer/config-transfer.service';
import type ConfigurationWorkflowService from '../../service/configuration-workflow.service';
import type ConfigurationWorkflowRunService from '../../service/configuration-workflow-run.service';
import type HistoryQueryService from '../../service/history-query.service';
import type LogService from '../../service/log.service';
import type MetricsHistoryReadService from '../../service/metrics-history-read.service';
import type NorthService from '../../service/north.service';
import type OIAnalyticsCommandService from '../../service/oia/oianalytics-command.service';
import type OIAnalyticsRegistrationService from '../../service/oia/oianalytics-registration.service';
import type OIBusService from '../../service/oibus.service';
import type ScanModeService from '../../service/scan-mode.service';
import type SouthService from '../../service/south.service';
import type TransformerService from '../../service/transformer.service';
import type UserService from '../../service/user.service';
import type UserSessionService from '../../service/user-session.service';
import type { CustomExpressRequest } from '../express';

export function createInjectServicesMiddleware(
  apiTokenService: ApiTokenService,
  auditService: AuditService,
  certificateService: CertificateService,
  configImportService: ConfigImportService,
  configTransferService: ConfigTransferService,
  configurationWorkflowRunService: ConfigurationWorkflowRunService,
  configurationWorkflowService: ConfigurationWorkflowService,
  historyQueryService: HistoryQueryService,
  logService: LogService,
  metricsHistoryReadService: MetricsHistoryReadService,
  northService: NorthService,
  oIAnalyticsCommandService: OIAnalyticsCommandService,
  oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
  oIBusService: OIBusService,
  scanModeService: ScanModeService,
  southService: SouthService,
  transformerService: TransformerService,
  userService: UserService,
  userSessionService: UserSessionService
) {
  return (req: Request, res: Response, next: NextFunction) => {
    (req as CustomExpressRequest).services = {
      apiTokenService,
      auditService,
      certificateService,
      configImportService,
      configTransferService,
      configurationWorkflowRunService,
      configurationWorkflowService,
      historyQueryService,
      logService,
      metricsHistoryReadService,
      northService,
      oIAnalyticsCommandService,
      oIAnalyticsRegistrationService,
      oIBusService,
      scanModeService,
      southService,
      transformerService,
      userService,
      userSessionService
    };
    return next();
  };
}
