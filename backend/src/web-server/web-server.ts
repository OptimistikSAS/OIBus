import express from 'express';
import cors from 'cors';
import bodyParser from 'body-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import Joi from 'joi';
import authMiddleware from './middlewares/auth.middleware';
import AuthenticationLimiter from './middlewares/authentication-limiter';
import EncryptionService from '../service/encryption.service';
import * as Http from 'http';
import SouthService from '../service/south.service';
import OIBusService from '../service/oibus.service';
import NorthService from '../service/north.service';
import ScanModeService from '../service/scan-mode.service';
import IPFilterService from '../service/ip-filter.service';
import OIAnalyticsCommandService from '../service/oia/oianalytics-command.service';
import OIAnalyticsRegistrationService from '../service/oia/oianalytics-registration.service';
import HistoryQueryService from '../service/history-query.service';
import ConfigurationWorkflowService from '../service/configuration-workflow.service';
import ConfigurationWorkflowRunService from '../service/configuration-workflow-run.service';
import CertificateService from '../service/certificate.service';
import UserService from '../service/user.service';
import LogService from '../service/log.service';
import TransformerService from '../service/transformer.service';
import ConfigTransferService from '../service/config-transfer/config-transfer.service';
import ConfigImportService, { ConfigImportError } from '../service/config-transfer/config-import.service';
import { Express } from 'express-serve-static-core';
import IpFilterMiddleware from './middlewares/ip-filter.middleware';
import { createInjectServicesMiddleware } from './middlewares/services.middleware';
import { RegisterRoutes } from './routes';
import AuditService from '../service/audit.service';
import path from 'path';
import multer from 'multer';
import { ValidateError } from 'tsoa';
import { NotFoundError, OIBusTestingError, OIBusValidationError } from '../model/types';
import os from 'node:os';
import type { ILogger } from '../model/logger.model';

// Endpoints that never require authentication: liveness/status checks used by monitoring
// tools and load balancers before any credentials could be presented.
const PUBLIC_PATHS = ['/api/engine/status', '/api/status'];

// Express matches the routes regardless of the case of the path: the middlewares must recognize an API path the same way
const isApiRoute = (path: string): boolean => path.toLowerCase().startsWith('/api/');

const requiresAuthentication = (path: string): boolean => isApiRoute(path) && !PUBLIC_PATHS.includes(path.toLowerCase());

// The HTTP status carried by the errors of Express and its middlewares
const statusOf = (err: unknown): number | undefined =>
  err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : undefined;

// Answers to the request bodies which cannot be read, by HTTP status
const BODY_ERRORS: Record<number, { error: string; message: string }> = {
  400: { error: 'Bad Request', message: 'Invalid request body' },
  413: { error: 'Payload Too Large', message: 'The request body is too large' },
  415: { error: 'Unsupported Media Type', message: 'Unsupported request body encoding' },
  422: { error: 'Unprocessable Entity', message: 'Invalid JSON payload' }
};

/**
 * OIBus web server - using express
 */
export default class WebServer {
  private _logger: ILogger;
  private _port: number;
  private _whiteList: Array<string> = [];
  private app: Express | null = null;
  private webServer: Http.Server | null = null;

  constructor(
    port: number,
    private readonly encryptionService: EncryptionService,
    private readonly auditService: AuditService,
    private readonly scanModeService: ScanModeService,
    private readonly ipFilterService: IPFilterService,
    private readonly certificateService: CertificateService,
    private readonly logService: LogService,
    private readonly userService: UserService,
    private readonly oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    private readonly oIAnalyticsCommandService: OIAnalyticsCommandService,
    private readonly oIBusService: OIBusService,
    private readonly southService: SouthService,
    private readonly northService: NorthService,
    private readonly transformerService: TransformerService,
    private readonly historyQueryService: HistoryQueryService,
    private readonly configurationWorkflowService: ConfigurationWorkflowService,
    private readonly configurationWorkflowRunService: ConfigurationWorkflowRunService,
    private readonly configTransferService: ConfigTransferService,
    private readonly configImportService: ConfigImportService,
    private readonly ignoreIpFilters: boolean,
    logger: ILogger
  ) {
    this._port = port;
    this._logger = logger;
    this._whiteList = this.ipFilterService.list().map(filter => filter.address);
  }

  get logger(): ILogger {
    return this._logger;
  }

  get port(): number {
    return this._port;
  }

  get whiteList(): Array<string> {
    return this._whiteList;
  }

  init(): void {
    this.app = express();

    // Helmet for Express with Content Security Policy
    this.app.use(
      helmet({
        contentSecurityPolicy: {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-eval'"], // unsafe-eval required for Monaco Editor
            styleSrc: ["'self'", "'unsafe-inline'"], // unsafe-inline required for Monaco Editor
            imgSrc: ["'self'", 'data:'], // data: required for SVG in styles
            fontSrc: ["'self'", 'data:'], // Allow base64 fonts for Monaco
            connectSrc: ["'self'"],
            workerSrc: ["'self'", 'blob:'], // blob: required for Monaco Editor workers
            upgradeInsecureRequests: null // Explicitly disable upgrades to HTTPS
          }
        },
        crossOriginEmbedderPolicy: false,
        crossOriginOpenerPolicy: false,
        crossOriginResourcePolicy: false,
        originAgentCluster: false,
        hsts: false
      })
    );
    this.app.disable('x-powered-by'); // Remove X-Powered-By header

    this.app.use(this.setupRequestLogging());

    // IP filter middleware
    const ipFilter = new IpFilterMiddleware(
      () => this.whiteList,
      () => this.logger,
      this.ignoreIpFilters
    );
    this.app.use(ipFilter.middleware());

    this.app.use(
      createInjectServicesMiddleware(
        this.auditService,
        this.certificateService,
        this.configImportService,
        this.configTransferService,
        this.configurationWorkflowRunService,
        this.configurationWorkflowService,
        this.historyQueryService,
        this.ipFilterService,
        this.logService,
        this.northService,
        this.oIAnalyticsCommandService,
        this.oIAnalyticsRegistrationService,
        this.oIBusService,
        this.scanModeService,
        this.southService,
        this.transformerService,
        this.userService
      )
    );

    // Static files for web client
    this.app.use(express.static(path.join(__dirname, '../../../frontend/browser')));

    // Static files for the embedded documentation site
    this.app.use('/documentation', express.static(path.join(__dirname, '../../../documentation')));

    // CORS middleware
    this.app.use(this.setupCors());

    // Create a function to check if a path is a static file
    const isStaticFile = (path: string) => {
      return path.startsWith('/assets/') || path === '/favicon.ico' || path === '/documentation' || path.startsWith('/documentation/');
    };

    // Rate limiting for configuration API endpoints
    const apiRateLimiter = rateLimit({
      windowMs: 60 * 1000, // 1 minute
      limit: 5_000, // max 100 requests per windowMs per IP
      message: { error: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
      skip: req => {
        // Skip rate limiting for:
        // - Content endpoints (unpredictable call frequency)
        // - Non-API routes
        return req.path.toLowerCase().startsWith('/api/content') || !isApiRoute(req.path);
      }
    });

    this.app.use(apiRateLimiter);

    // Authentication middleware for API routes. Ignore public path routes
    const authenticate = authMiddleware(this.userService, this.encryptionService, this.oIBusService, new AuthenticationLimiter());
    this.app.use((req, res, next) => {
      if (requiresAuthentication(req.path)) {
        return authenticate(req, res, next);
      }
      return next();
    });

    // Body parsers. Parsing a large body is costly: only the bodies of the authenticated requests are read, after the rate
    // limit. The other routes do not take a body
    for (const parser of [
      bodyParser.json({ limit: '20mb', strict: true }),
      bodyParser.text({ limit: '20mb' }),
      bodyParser.urlencoded({ extended: true, limit: '20mb' })
    ]) {
      this.app.use((req, res, next) => (requiresAuthentication(req.path) ? parser(req, res, next) : next()));
    }
    this.app.use(this.handleBodyParserErrors.bind(this));

    // Routes
    this.setupRoutes(this.app);
    this.app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err instanceof NotFoundError) {
        // Not Found Error trigger by OIBus at the service layer if an entity is not found
        return res.status(404).json({ error: err.message });
      }
      if (err instanceof OIBusValidationError) {
        // Validation Error trigger by OIBus at the service layer
        return res.status(400).json({
          message: err.message
        });
      }
      if (Joi.isError(err)) {
        // Settings rejected by the manifest validator at the service layer
        return res.status(400).json({
          message: err.message
        });
      }
      if (err instanceof OIBusTestingError) {
        // Validation Error trigger by OIBus at the service layer
        return res.status(400).json({
          message: err.message
        });
      }
      if (err instanceof ConfigImportError) {
        // Config import rejected the file (malformed, too new, or failed post-upgrade validation) —
        // nothing was written in any of these cases.
        return res.status(400).json({
          message: err.message,
          validationErrors: err.validationErrors
        });
      }
      if (err instanceof ValidateError) {
        // Validation Error trigger by tsoa at the HTTP layer
        return res.status(400).json({
          message: err.fields
        });
      }
      if (err) {
        const message = err instanceof Error ? err.message : 'Internal Server Error';
        return res.status(500).json({ error: message });
      }
      return next();
    });

    // Final middleware to serve Angular routes
    this.app.use((req, res, next) => {
      if (!isApiRoute(req.path) && !isStaticFile(req.path)) {
        // Pass an explicit callback: without one, a missing index.html can surface as a raw,
        // unhandled error event outside this request's next(err) chain instead of going
        // through our own error-handling middleware below.
        return res.sendFile(path.join(__dirname, '../../../frontend/browser', 'index.html'), err => {
          if (err) next(err);
        });
      }
      return next();
    });

    // Error handling
    this.app.use(this.handle404.bind(this));
    this.app.use(this.setupErrorHandling());

    this.start();
  }

  private setupRequestLogging(): express.RequestHandler {
    return (req, res, next) => {
      this.logger.trace(`${req.method} ${req.path}`);
      return next();
    };
  }

  private setupCors(): express.RequestHandler {
    const isDevelopment = process.env.NODE_ENV === 'development';

    const corsOptions = {
      origin: isDevelopment ? ['http://localhost:4200', 'http://127.0.0.1:4200'] : false,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
      credentials: true,
      maxAge: 86400 // 24 hours
    };
    return cors(corsOptions);
  }

  private setupRoutes(app: Express): void {
    // 1. Configure Disk Storage
    const storage = multer.diskStorage({
      destination: (req, file, cb) => {
        // Save to the operating system's default temporary directory
        cb(null, os.tmpdir());
      },
      filename: (req, file, cb) => {
        // Create a unique filename to prevent collisions if 2 users upload files with the same name
        cb(null, file.originalname);
      }
    });
    RegisterRoutes(app, {
      multer: multer({
        storage,
        limits: {
          fieldNameSize: 255
          // any other multer config
        }
      })
    });
  }

  private handle404(req: express.Request, res: express.Response): void {
    res.status(404).json({
      error: 'Not Found',
      message: `Cannot ${req.method} ${req.path}`
    });
  }

  /**
   * Answers the errors of the body parsers, which tell with a 4xx status that the request is at fault
   */
  private handleBodyParserErrors(err: unknown, req: express.Request, res: express.Response, next: express.NextFunction): void {
    const status = err instanceof SyntaxError && 'body' in err ? 422 : statusOf(err);
    if (status === undefined || status < 400 || status >= 500) {
      next(err);
      return;
    }
    const response = BODY_ERRORS[status] ?? BODY_ERRORS[400];
    // The message of the error is not logged: the one of a JSON error quotes the body, which can contain secrets
    this.logger.warn(`Request body of ${req.method} ${req.path} rejected with status ${status}: ${response.message}`);
    res.status(status).json(response);
  }

  private setupErrorHandling(): express.ErrorRequestHandler {
    // Express recognizes an error handler by its four parameters
    return (err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        // The response cannot be changed anymore: Express closes the connection
        return next(err);
      }

      // A file not found, such as the web page of a build without its frontend
      if (statusOf(err) === 404) {
        return this.handle404(req, res);
      }

      this.logger.error(`Unhandled error: ${err.stack}`);

      // Handle specific error types
      if (err.name === 'ValidationError') {
        return res.status(400).json({
          error: 'Validation Error',
          message: err.message
        });
      }

      // Default to 500 server error
      return res.status(500).json({
        error: 'Internal Server Error',
        message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong'
      });
    };
  }

  start(): void {
    this.oIBusService.loggerEvent.on('updated', (logger: ILogger) => {
      this._logger = logger;
    });

    this.oIBusService.portChangeEvent.on('updated', async (value: number) => {
      this._port = value;
      await this.stop();
      await this.start();
    });

    this.ipFilterService.whiteListEvent.on('update-white-list', (newWhiteList: Array<string>) => {
      this._whiteList = newWhiteList;
    });

    if (!this.app) return;

    this.webServer = this.app.listen(this.port, (error?: Error) => {
      if (error) {
        this.logger.error(`Could not start server on port ${this.port}: ${error.message}`);
      } else {
        this.logger.info(`OIBus web server started on ${this.port}`);
      }
    });
  }

  async stop(): Promise<void> {
    if (!this.webServer) return;

    try {
      this.webServer.closeAllConnections();
      await new Promise<void>(resolve => {
        this.webServer!.close(() => resolve());
        setTimeout(() => resolve(), 5000);
      });
    } catch (error) {
      this.logger.error(error);
    }
  }
}
