import type { LogDTO } from '../../shared/model/api/logs.model';
import type { Page } from '../../shared/model/common/types';
import type { Group, Item, LogSearchParam, Scope } from '../../shared/model/domain/logs.model';

import type { OIBusLog } from '../model/logs.model';
import { NotFoundError } from '../model/types';
import type LogRepository from '../repository/logs/log.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';

export default class LogService {
  protected readonly validator: JoiValidator;
  private logRepository: LogRepository;

  constructor(validator: JoiValidator, logRepository: LogRepository) {
    this.validator = validator;
    this.logRepository = logRepository;
  }

  search(searchParams: LogSearchParam): Page<OIBusLog> {
    return this.logRepository.search(searchParams);
  }

  suggestScopes(name: string): Array<Scope> {
    return this.logRepository.suggestScopes(name);
  }

  getScopeById(scopeId: string): Scope {
    const scope = this.logRepository.getScopeById(scopeId);
    if (!scope) {
      throw new NotFoundError(`Scope "${scopeId}" not found`);
    }
    return scope;
  }

  suggestItems(name: string, scopeId?: string): Array<Item> {
    return this.logRepository.suggestItems(name, scopeId);
  }

  getItemById(itemId: string): Item {
    const item = this.logRepository.getItemById(itemId);
    if (!item) {
      throw new NotFoundError(`Item "${itemId}" not found`);
    }
    return item;
  }

  suggestGroups(name: string, scopeId?: string): Array<Group> {
    return this.logRepository.suggestGroups(name, scopeId);
  }

  getGroupById(groupId: string): Group {
    const group = this.logRepository.getGroupById(groupId);
    if (!group) {
      throw new NotFoundError(`Group "${groupId}" not found`);
    }
    return group;
  }
}

export const toLogDTO = (log: OIBusLog): LogDTO => {
  return {
    timestamp: log.timestamp,
    level: log.level,
    scopeType: log.scopeType,
    scopeId: log.scopeId,
    scopeName: log.scopeName,
    itemId: log.itemId,
    itemName: log.itemName,
    groupId: log.groupId,
    groupName: log.groupName,
    message: log.message
  };
};
