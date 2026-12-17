import { Body, Controller, Get, Post, Put, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineSettingsDTO,
  EngineSettingsUpdateResultDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO,
  OIBusInfo
} from '../../../shared/model/api/engine.model';
import type { EngineMetrics } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import { LOKI_CERTIFICATE_NAME, toEngineSettingsDTO, UPSTREAM_PROXY_CERTIFICATE_NAME } from '../../service/oibus.service';
import { SECURITY_SCHEME } from '../authentication';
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['write:engine', 'write:access'])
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
  @Security(SECURITY_SCHEME, ['write:engine'])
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
  @Security(SECURITY_SCHEME, ['write:access'])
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
  @Security(SECURITY_SCHEME, ['write:engine'])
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
  @Security(SECURITY_SCHEME, ['write:engine'])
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
   * Updates only the logging parameters
   * @summary Update logger settings
   * @param {EngineLoggerCommandDTO} command.body.required - Logger settings to update
   */
  @Put('/engine/logger')
  @Security(SECURITY_SCHEME, ['write:engine'])
  @SuccessResponse(200, 'Engine logger settings updated successfully')
  async updateEngineLogger(@Body() command: EngineLoggerCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    // the certificate of the Loki server trusted in the form is removed from the store when the update fails
    await request.services.certificateService.saveTrustingServerCertificates(request.user.id, (trustServerIdentity: TrustServerIdentity) =>
      request.services.oIBusService.updateEngineLogger(command, request.user.id, identity =>
        trustServerIdentity(identity, LOKI_CERTIFICATE_NAME)
      )
    );
  }

  /**
   * Restarts the OIBus process
   * @summary Restart OIBus process
   */
  @Post('/engine/restart')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'Engine restart initiated successfully')
  async restart(@Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService;
    await oIBusService.restart();
  }

  /**
   * Returns version and system information about the OIBus instance
   * @summary Retrieve OIBus information
   * @returns {OIBusInfo} OIBus information including version, build, and system details
   */
  @Get('/engine/info')
  @Security(SECURITY_SCHEME, [])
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

  /**
   * Returns the current metrics of the OIBus engine (CPU, memory, uptime), refreshed every second
   * @summary Retrieve engine metrics
   * @returns {EngineMetrics} The engine metrics
   */
  @Get('/engine/metrics')
  @Security(SECURITY_SCHEME, ['read:metrics'])
  getEngineMetrics(@Request() request: CustomExpressRequest): EngineMetrics {
    return request.services.oIBusService.getEngineMetrics();
  }
}
