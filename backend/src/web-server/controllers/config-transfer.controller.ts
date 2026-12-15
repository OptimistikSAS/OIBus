import { Controller, Get, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/config-transfer')
@Tags('Config Transfer')
/**
 * Config Transfer API
 * @description Endpoint for exporting a full, secret-free snapshot of the OIBus configuration
 */
export class ConfigTransferController extends Controller {
  /**
   * Exports the full OIBus configuration (engine, scan modes, ip filters, certificates, south
   * connectors with their configuration workflows, north connectors, history queries, transformers
   * and users) as a single, secret-free JSON file: the same DTOs OIBus sends to OIAnalytics, under
   * `config`, stamped with the `oibusVersion` they come from
   * @summary Export configuration
   * @responseHeader Content-Type application/json
   * @responseHeader Content-Disposition attachment; filename=oibus-config-export.json
   */
  @Get('/export')
  @Security(SECURITY_SCHEME, ['read:config'])
  @SuccessResponse(200, 'Configuration exported successfully')
  exportConfiguration(@Request() request: CustomExpressRequest): void {
    const configTransferService = request.services.configTransferService;
    const envelope = configTransferService.exportConfiguration();
    request.res!.attachment('oibus-config-export.json');
    request.res!.contentType('application/json');
    request.res!.status(200).send(JSON.stringify(envelope, null, 2));
  }
}
