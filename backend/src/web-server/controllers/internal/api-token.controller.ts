import { Body, Controller, Delete, Get, Hidden, Path, Post, Request, Route, SuccessResponse } from '@tsoa/runtime';

import type { ApiTokenCommandDTO, ApiTokenDTO, CreatedApiTokenDTO } from '../../../../shared/model/internal/api-token.model';

import { toApiTokenDTO } from '../../../service/api-token.service';
import type { CustomExpressRequest } from '../../express';

@Route('/internal/api/api-tokens')
@Hidden()
/**
 * @class ApiTokenController
 * @description Endpoints the web UI uses to manage the API tokens of the current user: an internal API, changing without
 * notice. An API token is never accepted on the internal API, so a token cannot create or revoke tokens
 */
export class ApiTokenController extends Controller {
  /**
   * Lists the API tokens of the current user, without their secret
   * @summary List my API tokens
   */
  @Get('/')
  list(@Request() request: CustomExpressRequest): Array<ApiTokenDTO> {
    return request.services.apiTokenService.list(request.user.id).map(toApiTokenDTO);
  }

  /**
   * Creates an API token for the current user, and returns its secret: the only time it is given
   * @summary Create an API token
   */
  @Post('/')
  @SuccessResponse(201, 'API token created')
  async create(@Body() command: ApiTokenCommandDTO, @Request() request: CustomExpressRequest): Promise<CreatedApiTokenDTO> {
    const { token, secret } = await request.services.apiTokenService.create(command, request.user.id);
    return { token: toApiTokenDTO(token), secret };
  }

  /**
   * Revokes an API token of the current user: it is refused from the next request on
   * @summary Revoke an API token
   */
  @Delete('/{tokenId}')
  @SuccessResponse(204, 'API token revoked')
  delete(@Path() tokenId: string, @Request() request: CustomExpressRequest): void {
    request.services.apiTokenService.delete(tokenId, request.user.id);
  }
}
