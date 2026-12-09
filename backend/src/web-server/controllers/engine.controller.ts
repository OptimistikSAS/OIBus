import { Body, Controller, Get, Post, Put, Query, Request, Route, SuccessResponse, Tags } from '@tsoa/runtime';

import type {
  DataFlowLinkDTO,
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineMemoryDumpDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineSettingsDTO,
  EngineSettingsUpdateResultDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO,
  HomeMetrics,
  OIBusInfo
} from '../../../shared/model/api/engine.model';
import type { ServerIdentityReviewDTO } from '../../../shared/model/api/server-identity.model';
import type { EngineMetrics, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import { OIBusTestingError, OIBusValidationError } from '../../model/types';
import { toEngineSettingsDTO, UPSTREAM_PROXY_CERTIFICATE_NAME } from '../../service/oibus.service';
import type { CustomExpressRequest } from '../express';

/** Adds the certificate a server presents to the certificate store, as trusted, with this name */
type TrustServerIdentity = (identity: ServerIdentity, name: string) => { id: string };

@Route('/api')
@Tags('Engine')
/**
 * OIBus Engine Management API
 * @description Endpoints for managing the OIBus engine settings, metrics, and status
 */
export class EngineController extends Controller {
  /**
   * Returns the current configuration settings of the OIBus engine
   * @summary Retrieve engine configuration
   * @returns {EngineSettingsDTO} The engine settings
   */
  @Get('/engine')
  getEngineSettings(@Request() request: CustomExpressRequest): EngineSettingsDTO {
    const oIBusService = request.services.oIBusService;
    return toEngineSettingsDTO(
      oIBusService.getEngineSettings(),
      request.services.userService.getUserInfo.bind(request.services.userService)
    );
  }

  /**
   * Updates the configuration settings of the OIBus engine
   * @summary Update engine configuration
   * @param {EngineSettingsCommandDTO} command.body.required - Engine settings to update
   * @returns {EngineSettingsUpdateResultDTO} Information about whether a redirect is needed
   */
  @Put('/engine')
  @SuccessResponse(200, 'Engine settings updated successfully')
  async updateEngineSettings(
    @Body() command: EngineSettingsCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<EngineSettingsUpdateResultDTO> {
    const oIBusService = request.services.oIBusService;
    return await oIBusService.updateEngineSettings(command, request.user.id, request.ip);
  }

  /**
   * Updates only the engine general settings (name and description)
   * @summary Update engine general settings
   * @param {EngineGeneralCommandDTO} command.body.required - Engine general settings to update
   */
  @Put('/engine/general')
  @SuccessResponse(200, 'Engine general settings updated successfully')
  async updateEngineGeneral(@Body() command: EngineGeneralCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    return await request.services.oIBusService.updateEngineGeneral(command, request.user.id);
  }

  /**
   * Updates only the web server port
   * @summary Update web server settings
   * @param {EngineWebServerCommandDTO} command.body.required - Web server settings to update
   * @returns {EngineSettingsUpdateResultDTO} Information about whether a redirect is needed
   */
  @Put('/engine/web-server')
  @SuccessResponse(200, 'Engine web server settings updated successfully')
  async updateEngineWebServer(
    @Body() command: EngineWebServerCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<EngineSettingsUpdateResultDTO> {
    return await request.services.oIBusService.updateEngineWebServer(command, request.user.id, request.ip);
  }

  /**
   * Updates only the memory and concurrency limits of the transformations, shared by every North and history query. They
   * apply to the transformations starting next, without restart.
   * @summary Update transformation settings
   * @param {EngineTransformationCommandDTO} command.body.required - Transformation settings to update
   */
  @Put('/engine/transformation')
  @SuccessResponse(200, 'Engine transformation settings updated successfully')
  async updateEngineTransformation(
    @Body() command: EngineTransformationCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    return await request.services.oIBusService.updateEngineTransformation(command, request.user.id);
  }

  /**
   * Updates only the proxy settings
   * @summary Update proxy settings
   * @param {EngineProxyCommandDTO} command.body.required - Proxy settings to update
   */
  @Put('/engine/proxy')
  @SuccessResponse(200, 'Engine proxy settings updated successfully')
  async updateEngineProxy(@Body() command: EngineProxyCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    // the certificate of the upstream proxy trusted in the form is removed from the store when the update fails
    await request.services.certificateService.saveTrustingServerCertificates(request.user.id, (trustServerIdentity: TrustServerIdentity) =>
      request.services.oIBusService.updateEngineProxy(command, request.user.id, identity =>
        trustServerIdentity(identity, UPSTREAM_PROXY_CERTIFICATE_NAME)
      )
    );
  }

  /**
   * Tests the connection to the upstream proxy of the forward proxy settings (not saved yet). With an `https://` upstream
   * proxy, the result carries the identity it presents when its certificate does not validate, and the connection is only
   * tested further when it does. Nothing is sent to the upstream proxy, its credentials included.
   * @summary Test the connection to the upstream proxy
   * @param {EngineProxyCommandDTO} command.body.required - Proxy settings to test
   * @param withServerIdentity Whether to return the identity of the upstream proxy when its certificate does not validate,
   * for the user to review it, instead of failing
   */
  @Post('/engine/proxy/test-upstream')
  async testUpstreamProxy(
    @Body() command: EngineProxyCommandDTO,
    @Request() request: CustomExpressRequest,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    try {
      return await request.services.oIBusService.testUpstreamProxy(command, withServerIdentity ?? false);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Updates only the logging parameters
   * @summary Update logger settings
   * @param {EngineLoggerCommandDTO} command.body.required - Logger settings to update
   */
  @Put('/engine/logger')
  @SuccessResponse(200, 'Engine logger settings updated successfully')
  async updateEngineLogger(@Body() command: EngineLoggerCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    return await request.services.oIBusService.updateEngineLogger(command, request.user.id);
  }

  /**
   * Returns the current metrics of the OIBus engine (CPU, memory, uptime), refreshed every second
   * @summary Retrieve engine metrics
   * @returns {EngineMetrics} The engine metrics
   */
  @Get('/engine/metrics')
  getEngineMetrics(@Request() request: CustomExpressRequest): EngineMetrics {
    return request.services.oIBusService.getEngineMetrics();
  }

  /**
   * Returns the metrics displayed on the home page: the engine metrics and the metrics of every north and south connector
   * @summary Retrieve home page metrics
   * @returns {HomeMetrics} The engine, north and south connector metrics
   */
  @Get('/engine/home-metrics')
  getHomeMetrics(@Request() request: CustomExpressRequest): HomeMetrics {
    return request.services.oIBusService.getHomeMetrics();
  }

  /**
   * Returns the data flow displayed on the home page: for each north connector, enabled or not, the sources it takes data
   * from through its transformers and, for a south connector, the number of its enabled items whose data the north takes. The
   * content endpoints are left out when disabled, and the OIAnalytics setpoints when OIBus is not registered or does not allow
   * the setpoint commands
   * @summary Retrieve the data flow from the souths to the norths
   * @returns {Array<DataFlowLinkDTO>} One link per north connector and source of its transformers
   */
  @Get('/engine/data-flow')
  getDataFlow(@Request() request: CustomExpressRequest): Array<DataFlowLinkDTO> {
    return request.services.oIBusService.getDataFlow();
  }

  /**
   * Returns the connectors, the sides of the history queries and the registration with OIAnalytics refusing their server,
   * which presented an identity not trusted at their last connection: each awaits a user to review this identity and trust it
   * @summary Retrieve the server identities to review
   * @returns {Array<ServerIdentityReviewDTO>} What refuses its server until its identity is reviewed and trusted
   */
  @Get('/engine/server-identity-reviews')
  getServerIdentityReviews(@Request() request: CustomExpressRequest): Array<ServerIdentityReviewDTO> {
    return request.services.oIBusService.getServerIdentityReviews();
  }

  /**
   * Resets all metrics collected by the OIBus engine
   * @summary Reset metrics
   */
  @Post('/engine/metrics/reset')
  @SuccessResponse(204, 'Engine metrics reset successfully')
  async resetEngineMetrics(@Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService;
    await oIBusService.resetEngineMetrics();
  }

  /**
   * Restarts the OIBus process
   * @summary Restart OIBus process
   */
  @Post('/engine/restart')
  @SuccessResponse(204, 'Engine restart initiated successfully')
  async restart(@Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService;
    await oIBusService.restart();
  }

  /**
   * Writes a heap snapshot of the OIBus process memory in the data folder.
   * The whole process is blocked while the snapshot is written, which may disrupt data flows
   * @summary Dump OIBus memory
   * @returns {EngineMemoryDumpDTO} The name of the heap snapshot file written in the data folder
   */
  @Post('/engine/memory-dump')
  @SuccessResponse(200, 'Memory dump written successfully')
  dumpMemory(@Request() request: CustomExpressRequest): EngineMemoryDumpDTO {
    const oIBusService = request.services.oIBusService;
    return oIBusService.dumpMemory();
  }

  /**
   * Returns version and system information about the OIBus instance
   * @summary Retrieve OIBus information
   * @returns {OIBusInfo} OIBus information including version, build, and system details
   */
  @Get('/engine/info')
  getInfo(@Request() request: CustomExpressRequest): OIBusInfo {
    const oIBusService = request.services.oIBusService;
    return oIBusService.getInfo();
  }

  /**
   * Checks the current status of the OIBus engine. Used by Helm Charts.
   * This endpoint is public and does not require any authentication
   * @summary Check OIBus status
   */
  @Get('/engine/status')
  /* c8 ignore next */
  getOIBusStatus(@Request() _request: CustomExpressRequest): void {
    // intentionally empty — endpoint only checks that the server is reachable
  }

  /**
   * Legacy alias for `/api/engine/status`, kept unauthenticated for backward compatibility
   * with tools that still poll the pre-3.7 endpoint.
   * @summary Check OIBus status (legacy alias)
   */
  @Get('/status')
  getOIBusStatusLegacyAlias(@Request() request: CustomExpressRequest): void {
    return this.getOIBusStatus(request);
  }
}
