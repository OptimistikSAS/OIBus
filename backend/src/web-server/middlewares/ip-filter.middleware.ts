import { NextFunction, Request, Response } from 'express';

import type { ILogger } from '../../model/logger.model';
import { testIPOnFilter } from '../../service/utils';

export default class IpFilterMiddleware {
  /**
   * The allowed addresses and the logger can be replaced while the web server runs: they are read at each request
   */
  constructor(
    private getWhiteList: () => Array<string>,
    private getLogger: () => ILogger,
    private ignoreIpFilters: boolean
  ) {}

  public middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (this.ignoreIpFilters) {
        return next();
      }

      if (req.ip && testIPOnFilter(this.getWhiteList(), req.ip)) {
        return next();
      }

      this.getLogger().error(new Error(`IP address ${req.ip} is not authorized.`));
      return res.status(401).send(`Access denied. IP ADDRESS ${req.ip} UNAUTHORIZED`);
    };
  }
}
