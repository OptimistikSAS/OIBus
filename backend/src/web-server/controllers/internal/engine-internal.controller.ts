import { Body, Controller, Get, Hidden, Post, Query, Request, Route, SuccessResponse } from '@tsoa/runtime';

import type { EngineLoggerCommandDTO, EngineProxyCommandDTO } from '../../../../shared/model/api/engine.model';
import type { OIBusConnectionTestResult } from '../../../../shared/model/domain/engine.model';
import type {
  CertificateAuthoritiesDTO,
  DataFlowLinkDTO,
  EngineMemoryDumpDTO,
  HomeMetrics,
  SecurityWarningCommandDTO,
  SecurityWarningDTO
} from '../../../../shared/model/internal/engine.model';
import type { ServerIdentityReviewDTO } from '../../../../shared/model/internal/server-identity.model';

import { OIBusTestingError, OIBusValidationError } from '../../../model/types';
import type { CustomExpressRequest } from '../../express';

@Route('/internal/api')
@Hidden()
/**
 * @class EngineInternalController
 * @description Endpoints the web UI uses for the engine: an internal API, changing without notice
 */
export class EngineInternalController extends Controller {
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
   * Tests the export of the logs to Loki with the logging settings (not saved yet). With an `https://` Loki server, the result
   * carries the identity it presents when its certificate does not validate, and nothing is sent to it until it does. Then an
   * empty push (no log) tells whether the Loki server takes the credentials.
   * @summary Test the export of the logs to Loki
   * @param {EngineLoggerCommandDTO} command.body.required - Logger settings to test
   * @param withServerIdentity Whether to return the identity of the Loki server when its certificate does not validate, for
   * the user to review it, instead of failing
   */
  @Post('/engine/logger/test-loki')
  async testLoki(
    @Body() command: EngineLoggerCommandDTO,
    @Request() request: CustomExpressRequest,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    try {
      return await request.services.oIBusService.testLoki(command, withServerIdentity ?? false);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Tests the export of the logs to syslog with the logging settings (not saved yet), over TCP or TLS. Over TLS, the result
   * carries the identity of the syslog server when its certificate does not validate, and nothing is sent to it until it
   * does. Then a test message is sent to the syslog server.
   * @summary Test the export of the logs to syslog
   * @param {EngineLoggerCommandDTO} command.body.required - Logger settings to test
   * @param withServerIdentity Whether to return the identity of the syslog server when its certificate does not validate,
   * for the user to review it, instead of failing
   */
  @Post('/engine/logger/test-syslog')
  async testSyslog(
    @Body() command: EngineLoggerCommandDTO,
    @Request() request: CustomExpressRequest,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    try {
      return await request.services.oIBusService.testSyslog(command, withServerIdentity ?? false);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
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
   * Returns the certification authorities the standard validation of the certificate of a server trusts: the ones bundled
   * with Node.js, and the ones read from the operating system when the engine settings ask for them
   * @summary Retrieve the certification authorities of the standard validation
   * @returns {CertificateAuthoritiesDTO} The certification authorities trusted, and where the ones of the operating system are read
   */
  @Get('/engine/certificate-authorities')
  getCertificateAuthorities(@Request() request: CustomExpressRequest): CertificateAuthoritiesDTO {
    return request.services.oIBusService.getCertificateAuthorities();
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
   * Returns the security warnings of the engine (the web server or the proxy server serving HTTP, or HTTPS with a
   * self-signed certificate), each telling whether the user ignores it
   * @summary Retrieve the security warnings
   * @returns {Array<SecurityWarningDTO>} The security warnings of the engine
   */
  @Get('/engine/security-warnings')
  getSecurityWarnings(@Request() request: CustomExpressRequest): Array<SecurityWarningDTO> {
    return request.services.oIBusService.getSecurityWarnings(request.user.id);
  }

  /**
   * Hides a security warning from the user, for the certificate it is about: it shows again for another certificate. Only a
   * current warning of the engine can be ignored
   * @summary Ignore a security warning
   * @param {SecurityWarningCommandDTO} command.body.required - The warning to ignore
   */
  @Post('/engine/security-warnings/ignore')
  @SuccessResponse(204, 'Warning ignored')
  ignoreSecurityWarning(@Body() command: SecurityWarningCommandDTO, @Request() request: CustomExpressRequest): void {
    request.services.oIBusService.ignoreSecurityWarning(request.user.id, command);
  }

  /**
   * Shows again to the user a security warning they ignored
   * @summary Show a security warning again
   * @param {SecurityWarningCommandDTO} command.body.required - The warning to show again
   */
  @Post('/engine/security-warnings/restore')
  @SuccessResponse(204, 'Warning shown again')
  restoreSecurityWarning(@Body() command: SecurityWarningCommandDTO, @Request() request: CustomExpressRequest): void {
    request.services.userService.restoreWarning(request.user.id, command);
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
   * Writes a heap snapshot of the OIBus process memory in the data folder, without the values it holds (secrets, data).
   * The whole process is blocked while the snapshot is taken, which may disrupt data flows
   * @summary Dump OIBus memory
   * @returns {EngineMemoryDumpDTO} The name of the heap snapshot file written in the data folder
   */
  @Post('/engine/memory-dump')
  @SuccessResponse(200, 'Memory dump written successfully')
  async dumpMemory(@Request() request: CustomExpressRequest): Promise<EngineMemoryDumpDTO> {
    const oIBusService = request.services.oIBusService;
    return await oIBusService.dumpMemory();
  }
}
