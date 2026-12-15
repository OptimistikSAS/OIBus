import { Body, Controller, Get, Post, Put, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import type { RegistrationSettingsCommandDTO, RegistrationSettingsDTO } from '../../../shared/model/api/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import { toOIAnalyticsRegistrationDTO } from '../../service/oia/oianalytics-registration.service';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

/** Adds the certificate a server presents to the certificate store, under this name (see `CertificateService`) */
type TrustServerIdentity = (identity: ServerIdentity, name: string) => { id: string };

@Route('/api/oianalytics')
@Tags('OIAnalytics Registration')
/**
 * OIAnalytics Registration Management API
 * @description Endpoints for managing OIAnalytics service registration and connection settings
 */
export class OIAnalyticsRegistrationController extends Controller {
  /**
   * Returns the current OIAnalytics registration settings
   * @summary Retrieve registration settings
   * @returns {Promise<RegistrationSettingsDTO>} The registration settings
   */
  @Get('/registration')
  @Security(SECURITY_SCHEME, ['read:config'])
  getRegistrationSettings(@Request() request: CustomExpressRequest): RegistrationSettingsDTO {
    const oIAnalyticsRegistrationService = request.services.oIAnalyticsRegistrationService;
    return toOIAnalyticsRegistrationDTO(oIAnalyticsRegistrationService.getRegistrationSettings(), id =>
      request.services.userService.getUserInfo(id)
    );
  }

  /**
   * Registers the current instance of OIBus with the OIAnalytics service
   * @summary Register service
   * @param {RegistrationSettingsCommandDTO} requestBody.body.required - Registration settings
   */
  @Post('/register')
  @Security(SECURITY_SCHEME, ['write:registration'])
  @SuccessResponse(204, 'Registration completed successfully')
  async register(@Body() requestBody: RegistrationSettingsCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    const oIAnalyticsRegistrationService = request.services.oIAnalyticsRegistrationService;
    // the certificate trusted in the form is removed from the store when the registration fails
    await request.services.certificateService.saveTrustingServerCertificates(request.user.id, (trustServerIdentity: TrustServerIdentity) =>
      oIAnalyticsRegistrationService.register(requestBody, request.user.id, identity => trustServerIdentity(identity, 'OIAnalytics server'))
    );
  }

  /**
   * Updates the connection settings for the OIAnalytics service
   * @summary Update connection settings
   * @param {RegistrationSettingsCommandDTO} requestBody.body.required - Updated connection settings
   */
  @Put('/registration')
  @Security(SECURITY_SCHEME, ['write:registration'])
  @SuccessResponse(204, 'Connection settings updated successfully')
  async editRegistrationSettings(
    @Body() requestBody: RegistrationSettingsCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const oIAnalyticsRegistrationService = request.services.oIAnalyticsRegistrationService;
    await request.services.certificateService.saveTrustingServerCertificates(request.user.id, (trustServerIdentity: TrustServerIdentity) =>
      oIAnalyticsRegistrationService.editRegistrationSettings(requestBody, request.user.id, identity =>
        trustServerIdentity(identity, 'OIAnalytics server')
      )
    );
  }

  /**
   * Unregister from OIAnalytics service. OIBus will still be registered on OIAnalytics. It must be removed manually
   * @summary Unregister service
   */

  @Post('/unregister')
  @Security(SECURITY_SCHEME, ['write:registration'])
  @SuccessResponse(204, 'Unregistration completed successfully')
  unregister(@Request() request: CustomExpressRequest): void {
    const oIAnalyticsRegistrationService = request.services.oIAnalyticsRegistrationService;
    oIAnalyticsRegistrationService.unregister();
  }
}
