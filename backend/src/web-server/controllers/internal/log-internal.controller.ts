import { Controller, Get, Hidden, Path, Query, Request, Route } from '@tsoa/runtime';

import type { Group, Item, Scope } from '../../../../shared/model/domain/logs.model';

import type { CustomExpressRequest } from '../../express';

@Route('/internal/api/logs')
@Hidden()
/**
 * @class LogInternalController
 * @description Endpoints the web UI uses for the logs: an internal API, changing without notice
 */
export class LogInternalController extends Controller {
  /**
   * Returns a list of scope suggestions based on the provided name fragment
   * @summary Get scope suggestions
   * @returns {Promise<Array<Scope>>} Array of matching scope objects
   */
  @Get('/scopes/suggest')
  suggestScopes(@Query() name = '', @Request() request: CustomExpressRequest): Array<Scope> {
    const logService = request.services.logService;
    return logService.suggestScopes(name);
  }

  /**
   * Retrieves details for a specific log scope by its ID
   * @summary Get log scope details
   * @param {string} scopeId.path.required - Scope ID
   * @returns {Promise<Scope|null>} Scope object or null if not found
   */
  @Get('/scopes/{scopeId}')
  getScopeById(@Path() scopeId: string, @Request() request: CustomExpressRequest): Scope {
    const logService = request.services.logService;
    return logService.getScopeById(scopeId);
  }

  /**
   * Returns a list of item suggestions based on the provided name fragment
   * @summary Get item suggestions
   * @param scopeId Optional scope ID (e.g. connector or history query ID) to restrict suggestions to that scope only.
   * @returns {Promise<Array<Item>>} Array of matching item objects
   */
  @Get('/items/suggest')
  suggestItems(@Query() name = '', @Query() scopeId = '', @Request() request: CustomExpressRequest): Array<Item> {
    const logService = request.services.logService;
    return logService.suggestItems(name, scopeId || undefined);
  }

  /**
   * Retrieves details for a specific log item by its ID
   * @summary Get log item details
   * @param {string} itemId.path.required - Item ID
   * @returns {Promise<Item>} Item object or 404 if not found
   */
  @Get('/items/{itemId}')
  getItemById(@Path() itemId: string, @Request() request: CustomExpressRequest): Item {
    const logService = request.services.logService;
    return logService.getItemById(itemId);
  }

  /**
   * Returns a list of group suggestions based on the provided name fragment
   * @summary Get group suggestions
   * @param scopeId Optional scope ID (e.g. connector ID) to restrict suggestions to that scope only.
   * @returns {Promise<Array<Group>>} Array of matching group objects
   */
  @Get('/groups/suggest')
  suggestGroups(@Query() name = '', @Query() scopeId = '', @Request() request: CustomExpressRequest): Array<Group> {
    const logService = request.services.logService;
    return logService.suggestGroups(name, scopeId || undefined);
  }

  /**
   * Retrieves details for a specific log group by its ID
   * @summary Get log group details
   * @param {string} groupId.path.required - Group ID
   * @returns {Promise<Group>} Group object or 404 if not found
   */
  @Get('/groups/{groupId}')
  getGroupById(@Path() groupId: string, @Request() request: CustomExpressRequest): Group {
    const logService = request.services.logService;
    return logService.getGroupById(groupId);
  }
}
