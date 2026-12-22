import type { NextFunction, Request, Response } from 'express';

import type { ILogger } from '../../model/logger.model';
import type { AddressAllowList } from '../../service/utils';
import { isContentEndpoint } from '../paths';

/**
 * Rejects the requests coming from a remote address that is not allowed: the content endpoints (`/api/content`) have
 * their own allowed addresses, checked instead of the ones of the web server.
 */
export default class AllowedAddressesMiddleware {
  private readonly getAllowLists: () => { webServer: AddressAllowList; contentEndpoint: AddressAllowList };
  private readonly getLogger: () => ILogger;
  private readonly ignoreAllowedAddresses: boolean;

  constructor(
    getAllowLists: () => { webServer: AddressAllowList; contentEndpoint: AddressAllowList },
    getLogger: () => ILogger,
    ignoreAllowedAddresses: boolean
  ) {
    this.getAllowLists = getAllowLists;
    this.getLogger = getLogger;
    this.ignoreAllowedAddresses = ignoreAllowedAddresses;
  }

  public middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (this.ignoreAllowedAddresses) {
        return next();
      }

      const toContentEndpoint = isContentEndpoint(req.path);
      const allowLists = this.getAllowLists();
      const allowList = toContentEndpoint ? allowLists.contentEndpoint : allowLists.webServer;
      if (req.ip && allowList.allows(req.ip)) {
        return next();
      }

      this.getLogger().warn(
        `Request ${req.method} ${req.path} from ${req.ip} rejected: the address is not allowed to reach the ` +
          `${toContentEndpoint ? 'content endpoints' : 'web server'}`
      );
      return res.status(403).send(`Access denied. IP address ${req.ip} is not allowed`);
    };
  }
}
