import { Body, Controller, Get, Hidden, Post, Query, Request, Route } from '@tsoa/runtime';

import type { ScanModeUsage } from '../../../../shared/model/domain/scan-mode.model';
import type { ScanModeNextExecutionsDTO, ValidatedCronExpression } from '../../../../shared/model/internal/scan-mode.model';

import type ScanModeService from '../../../service/scan-mode.service';
import type { CustomExpressRequest } from '../../express';

@Route('/internal/api/scan-modes')
@Hidden()
/**
 * @class ScanModeInternalController
 * @description Endpoints the web UI uses for the scan modes: an internal API, changing without notice
 */
export class ScanModeInternalController extends Controller {
  /**
   * Retrieves what uses the scan modes: the items, item groups and configuration workflows of the souths, and the cache
   * of the norths and history queries
   * @summary List the usages of the scan modes
   * @returns {Array<ScanModeUsage>} The usages, by scan mode, south, north or history query and purpose
   */
  @Get('/usages')
  findAllUsages(@Request() request: CustomExpressRequest): Array<ScanModeUsage> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.findAllUsages();
  }

  /**
   * Retrieves the next executions of the scan modes: the ticks of their schedule their activation window lets through
   * @summary List the next executions of the scan modes
   * @param count How many executions to compute for each scan mode (1 to 10)
   * @returns {Array<ScanModeNextExecutionsDTO>} The next executions of each scan mode
   */
  @Get('/next-executions')
  findAllNextExecutions(@Query() count = 3, @Request() request: CustomExpressRequest): Array<ScanModeNextExecutionsDTO> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.findAllNextExecutions(Math.min(Math.max(Math.trunc(Number(count)) || 3, 1), 10));
  }

  /**
   * Validates a cron expression to ensure it's properly formatted
   * @summary Validate cron expression
   * @returns {Promise<ValidatedCronExpression>} The cron validation with next execution times
   */
  @Post('/verify')
  verifyCron(@Body() command: { cron: string }, @Request() request: CustomExpressRequest): ValidatedCronExpression {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.verifyCron(command);
  }
}
