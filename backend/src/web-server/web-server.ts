import fs from 'node:fs';
import * as Http from 'http';
import * as Https from 'https';
import path from 'path';

import { ValidateError } from '@tsoa/runtime';
import bodyParser from 'body-parser';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Express } from 'express-serve-static-core';
import helmet from 'helmet';
import Joi from 'joi';
import { DateTime } from 'luxon';
import multer from 'multer';

import type { SouthExploreErrorResponse } from '../../shared/model/internal/south-connector.model';

import type { EngineSettings } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import { NotFoundError, OIBusExploreError, OIBusTestingError, OIBusValidationError } from '../model/types';
import type ApiTokenService from '../service/api-token.service';
import type AuditService from '../service/audit.service';
import type CertificateService from '../service/certificate.service';
import type ConfigImportService from '../service/config-transfer/config-import.service';
import { ConfigImportError } from '../service/config-transfer/config-import.service';
import type ConfigTransferService from '../service/config-transfer/config-transfer.service';
import type ConfigurationWorkflowService from '../service/configuration-workflow.service';
import type ConfigurationWorkflowRunService from '../service/configuration-workflow-run.service';
import type HistoryQueryService from '../service/history-query.service';
import type LogService from '../service/log.service';
import type MetricsHistoryReadService from '../service/metrics-history-read.service';
import type NorthService from '../service/north.service';
import type OIAnalyticsCommandService from '../service/oia/oianalytics-command.service';
import type OIAnalyticsRegistrationService from '../service/oia/oianalytics-registration.service';
import type OIBusService from '../service/oibus.service';
import type ScanModeService from '../service/scan-mode.service';
import type SouthService from '../service/south.service';
import type TransformerService from '../service/transformer.service';
import type UserService from '../service/user.service';
import type UserSessionService from '../service/user-session.service';
import { AddressAllowList } from '../service/utils';
import { isSelfSignedCertificate, readTrustedCertificate } from '../service/utils-certificate';
import { MissingScopeError, NotAuthenticatedError } from './authentication';
import AllowedAddressesMiddleware from './middlewares/allowed-addresses.middleware';
import authMiddleware, { AUTHENTICATION_REALM } from './middlewares/auth.middleware';
import AuthenticationLimiter from './middlewares/authentication-limiter';
import { createInjectServicesMiddleware } from './middlewares/services.middleware';
import { isApiPath, isContentEndpoint, isDocumentationPath, requiresAuthentication } from './paths';
import { RegisterRoutes } from './routes';
import { SERVER_TLS_OPTIONS } from './server-tls';
import { createUploadMiddleware, fileTooLargeMessage, MEBIBYTE, rejectOversizedUpload, uploadLimitOf } from './upload';

/** Browsers reach the host name of OIBus only with HTTPS for a year (its subdomains are left out) */
const STRICT_TRANSPORT_SECURITY_MAX_AGE = 31_536_000;
const STRICT_TRANSPORT_SECURITY_NOT_SENT = 'Strict-Transport-Security is not sent while the web server serves a self-signed certificate';

// The frontend build names its scripts, styles and fonts with a hash of their content (e.g. chunk-SWKI37E4.js): such a file
// never changes, so the browser can keep it instead of revalidating it on each page load. The other files (index.html, which
// references the hashed ones, and the images) keep the default revalidation, so that an upgrade is seen right away.
const HASHED_FRONTEND_FILE = /-[A-Z0-9]{8}\.(js|css|woff2?|ttf)$/;
const setFrontendCacheHeaders = (res: express.Response, filePath: string) => {
  if (HASHED_FRONTEND_FILE.test(path.basename(filePath))) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
};

// Content Security Policy of the web UI. Angular and CodeMirror add their styles at runtime, in <style> elements: they need
// 'unsafe-inline' in style-src. The images of the Bootstrap form controls are data: URLs in the styles
const WEB_UI_CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:'],
  fontSrc: ["'self'"],
  connectSrc: ["'self'"],
  upgradeInsecureRequests: null // OIBus is often served over HTTP: don't upgrade its requests to HTTPS
};
// The API reference of the embedded documentation (Redoc) runs its search in a worker created from a blob: URL
const DOCUMENTATION_CSP_DIRECTIVES = { ...WEB_UI_CSP_DIRECTIVES, workerSrc: ["'self'", 'blob:'] };

/** The HTTP status carried by the errors of Express and its middlewares */
const statusOf = (err: unknown): number | undefined =>
  err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : undefined;

/** Answers to the request bodies which cannot be read, by HTTP status */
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
  private _settings: EngineSettings['webServer'];
  private allowLists: { webServer: AddressAllowList; contentEndpoint: AddressAllowList };
  // Parses the JSON bodies sent to the content endpoint, with the size limit of the settings
  private contentBodyParser: express.RequestHandler;
  private app: Express | null = null;
  private webServer: Http.Server | Https.Server | null = null;
  // Bumped at each start and stop: the listen callback of a server stopped meanwhile records nothing
  private serverGeneration = 0;
  /** Whether the web server serves HTTPS with a certificate which is not self-signed, since it started */
  private servesTrustedHttps = false;
  /** When the certificate the web server serves HTTPS with expires, since it started */
  private servedCertificateExpiry: DateTime | null = null;
  /** Whether the web server serves HTTPS with a self-signed certificate, since it started */
  private servesSelfSignedHttps = false;
  // Kept across the restarts of the web server, so that they do not reset the failed authentications
  private readonly authenticationLimiter = new AuthenticationLimiter();

  private readonly auditService: AuditService;
  private readonly scanModeService: ScanModeService;
  private readonly certificateService: CertificateService;
  private readonly logService: LogService;
  private readonly metricsHistoryReadService: MetricsHistoryReadService;
  private readonly userService: UserService;
  private readonly apiTokenService: ApiTokenService;
  private readonly userSessionService: UserSessionService;
  private readonly oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;
  private readonly oIAnalyticsCommandService: OIAnalyticsCommandService;
  private readonly oIBusService: OIBusService;
  private readonly southService: SouthService;
  private readonly northService: NorthService;
  private readonly transformerService: TransformerService;
  private readonly historyQueryService: HistoryQueryService;
  private readonly configurationWorkflowService: ConfigurationWorkflowService;
  private readonly configurationWorkflowRunService: ConfigurationWorkflowRunService;
  private readonly configTransferService: ConfigTransferService;
  private readonly configImportService: ConfigImportService;
  private readonly ignoreIpFilters: boolean;
  private readonly uploadFolder: string;

  constructor(
    settings: EngineSettings['webServer'],
    auditService: AuditService,
    scanModeService: ScanModeService,
    certificateService: CertificateService,
    logService: LogService,
    metricsHistoryReadService: MetricsHistoryReadService,
    userService: UserService,
    apiTokenService: ApiTokenService,
    userSessionService: UserSessionService,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    oIAnalyticsCommandService: OIAnalyticsCommandService,
    oIBusService: OIBusService,
    southService: SouthService,
    northService: NorthService,
    transformerService: TransformerService,
    historyQueryService: HistoryQueryService,
    configurationWorkflowService: ConfigurationWorkflowService,
    configurationWorkflowRunService: ConfigurationWorkflowRunService,
    configTransferService: ConfigTransferService,
    configImportService: ConfigImportService,
    ignoreIpFilters: boolean,
    uploadFolder: string,
    logger: ILogger
  ) {
    this.auditService = auditService;
    this.scanModeService = scanModeService;
    this.certificateService = certificateService;
    this.logService = logService;
    this.metricsHistoryReadService = metricsHistoryReadService;
    this.userService = userService;
    this.apiTokenService = apiTokenService;
    this.userSessionService = userSessionService;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
    this.oIAnalyticsCommandService = oIAnalyticsCommandService;
    this.oIBusService = oIBusService;
    this.southService = southService;
    this.northService = northService;
    this.transformerService = transformerService;
    this.historyQueryService = historyQueryService;
    this.configurationWorkflowService = configurationWorkflowService;
    this.configurationWorkflowRunService = configurationWorkflowRunService;
    this.configTransferService = configTransferService;
    this.configImportService = configImportService;
    this.ignoreIpFilters = ignoreIpFilters;
    this.uploadFolder = uploadFolder;
    this._settings = settings;
    this._logger = logger;
    this.allowLists = toAllowLists(settings);
    this.contentBodyParser = toContentBodyParser(settings);
  }

  get logger(): ILogger {
    return this._logger;
  }

  get port(): number {
    return this._settings.port;
  }

  get settings(): EngineSettings['webServer'] {
    return this._settings;
  }

  init(): void {
    this.oIBusService.loggerEvent.on('updated', (logger: ILogger) => {
      this._logger = logger;
    });

    this.oIBusService.webServerChangeEvent.on('updated', async (settings: EngineSettings['webServer']) => {
      this.applySettings(settings);
      await this.stop();
      this.start();
    });

    // The allowed addresses, the content endpoint settings (their size limits included) and Strict-Transport-Security apply
    // to the next requests, without restarting the web server. Strict-Transport-Security enabled is not sent with a
    // self-signed certificate: warned here, as a restart does
    this.oIBusService.webServerChangeEvent.on('access-updated', (settings: EngineSettings['webServer']) => {
      if (settings.strictTransportSecurity && !this._settings.strictTransportSecurity && this.servesSelfSignedHttps) {
        this.logger.warn(STRICT_TRANSPORT_SECURITY_NOT_SENT);
      }
      this.applySettings(settings);
    });

    this.app = express();
    // The routes only match the exact case of their path. The middlewares below recognize a path whatever its case (see
    // `paths.ts`): a request in another case is authenticated like the others, then does not reach any route
    this.app.set('case sensitive routing', true);

    // Helmet for Express, with the Content Security Policy of the web UI, or of the embedded documentation
    const webUiCsp = helmet.contentSecurityPolicy({ directives: WEB_UI_CSP_DIRECTIVES });
    const documentationCsp = helmet.contentSecurityPolicy({ directives: DOCUMENTATION_CSP_DIRECTIVES });
    this.app.use((req, res, next) => (isDocumentationPath(req.path) ? documentationCsp : webUiCsp)(req, res, next));
    this.app.use(
      helmet({
        contentSecurityPolicy: false,
        crossOriginEmbedderPolicy: false,
        crossOriginOpenerPolicy: false,
        crossOriginResourcePolicy: false,
        originAgentCluster: false,
        hsts: false
      })
    );
    // Strict-Transport-Security, when enabled, only with a certificate browsers can validate: they refuse to go on despite a
    // certificate they cannot validate (which a self-signed one never is) once they have received it. They forget it when the
    // certificate expires, for the users to still reach OIBus and renew it
    this.app.use((_req, res, next) => {
      const maxAge = this.getStrictTransportSecurityMaxAge();
      if (maxAge > 0) {
        res.setHeader('Strict-Transport-Security', `max-age=${maxAge}`);
      }
      next();
    });
    this.app.disable('x-powered-by'); // Remove X-Powered-By header

    this.app.use(this.setupRequestLogging());

    const allowedAddresses = new AllowedAddressesMiddleware(
      () => this.allowLists,
      () => this.logger,
      this.ignoreIpFilters
    );
    this.app.use(allowedAddresses.middleware());

    this.app.use(
      createInjectServicesMiddleware(
        this.apiTokenService,
        this.auditService,
        this.certificateService,
        this.configImportService,
        this.configTransferService,
        this.configurationWorkflowRunService,
        this.configurationWorkflowService,
        this.historyQueryService,
        this.logService,
        this.metricsHistoryReadService,
        this.northService,
        this.oIAnalyticsCommandService,
        this.oIAnalyticsRegistrationService,
        this.oIBusService,
        this.scanModeService,
        this.southService,
        this.transformerService,
        this.userService,
        this.userSessionService
      )
    );

    // Static files for web client
    const frontendFolder = path.join(__dirname, '../../../frontend/browser');
    this.app.use(express.static(frontendFolder, { setHeaders: setFrontendCacheHeaders }));

    // Static files for the embedded documentation site
    this.app.use('/documentation', express.static(path.join(__dirname, '../../../documentation')));

    // CORS middleware
    this.app.use(this.setupCors());

    // Create a function to check if a path is a static file
    const isStaticFile = (path: string) => {
      return path.startsWith('/assets/') || path === '/favicon.ico' || isDocumentationPath(path);
    };

    // Rate limiting for configuration API endpoints
    const apiRateLimiter = rateLimit({
      windowMs: 60 * 1000, // 1 minute
      limit: 5_000, // max 5,000 requests per windowMs per IP
      message: { error: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
      skip: req => {
        // Skip rate limiting for:
        // - Content endpoints (unpredictable call frequency)
        // - Non-API routes
        return isContentEndpoint(req.path) || !isApiPath(req.path);
      }
    });

    this.app.use(apiRateLimiter);

    // Content endpoints, through which external systems push data to the Norths: rejected when disabled, before
    // authenticating the request and storing its upload
    this.app.use('/api/content', (req, res, next) => {
      if (!this._settings.contentEndpoint.enabled) {
        return res.status(403).json({ error: 'Forbidden', message: 'The content endpoints are disabled in the web server settings' });
      }
      return next();
    });

    // Authentication middleware for the API routes, public and internal. Ignore public path routes
    this.app.use((req, res, next) => {
      if (requiresAuthentication(req.path)) {
        return authMiddleware(
          this.userService,
          this.apiTokenService,
          this.userSessionService,
          this.oIBusService,
          this.authenticationLimiter
        )(req, res, next);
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
      this.app.use((req, res, next) =>
        requiresAuthentication(req.path) && !isContentEndpoint(req.path) ? parser(req, res, next) : next()
      );
    }
    // The JSON body sent to the content endpoint has the size limit of the settings. Another type of body is not read: the
    // endpoint rejects it
    this.app.use('/api/content/content', (req, res, next) => this.contentBodyParser(req, res, next));
    this.app.use(this.handleBodyParserErrors.bind(this));

    // Routes
    // The file sent to the content endpoint has the size limit of the settings, the other uploads a fixed one
    this.app.use(
      '/api/content/file',
      rejectOversizedUpload(() => this._settings.contentEndpoint.maxFileSize * MEBIBYTE)
    );
    this.removeLeftoverUploads();
    this.setupRoutes(this.app);
    this.app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err instanceof multer.MulterError) {
        // An upload rejected by multer: too large (413), or not what the endpoint expects (400)
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ message: fileTooLargeMessage(uploadLimitOf(res)) });
        }
        return res.status(400).json({ message: err.message });
      }
      if (err instanceof NotAuthenticatedError) {
        return res.set('WWW-Authenticate', `Bearer realm="${AUTHENTICATION_REALM}"`).status(401).json({ error: err.message, status: 401 });
      }
      if (err instanceof MissingScopeError) {
        // An API token without a scope the endpoint requires (see expressAuthentication)
        return res.status(403).json({ error: err.message, status: 403 });
      }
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
      if (err instanceof OIBusExploreError) {
        // A data source could not be explored, with why when it can be told
        const body: SouthExploreErrorResponse = { message: err.message, kind: err.kind };
        return res.status(400).json(body);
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
      if (!isApiPath(req.path) && !isStaticFile(req.path)) {
        // Pass an explicit callback: without one, a missing index.html can surface as a raw,
        // unhandled error event outside this request's next(err) chain instead of going
        // through our own error-handling middleware below.
        // The folder is given as root: send refuses a path with a segment starting with a dot, and only checks the part
        // after the root (as for express.static). Otherwise OIBus run from a checkout under a folder starting with a dot
        // (such as .claude/worktrees) could not serve the frontend; the binaries serve it from /snapshot
        return res.sendFile('index.html', { root: frontendFolder }, err => {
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
    RegisterRoutes(app, { multer: createUploadMiddleware(this.uploadFolder) });
  }

  private applySettings(settings: EngineSettings['webServer']): void {
    this._settings = settings;
    this.allowLists = toAllowLists(settings);
    this.contentBodyParser = toContentBodyParser(settings);
  }

  /**
   * Remove the uploads left by a previous run: an upload is removed once its request is handled, unless OIBus stopped
   * meanwhile.
   */
  private removeLeftoverUploads(): void {
    try {
      fs.rmSync(this.uploadFolder, { recursive: true, force: true });
    } catch (error: unknown) {
      this.logger.warn(`Could not remove the uploads left in "${this.uploadFolder}": ${(error as Error).message}`);
    }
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
    const response =
      err instanceof Error && 'type' in err && err.type === 'entity.too.large' && 'limit' in err
        ? { message: `The request body is larger than the limit of ${err.limit} bytes` }
        : (BODY_ERRORS[status] ?? BODY_ERRORS[400]);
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
    if (!this.app) return;

    const credentials = this.getHttpsCredentials();
    const selfSigned = credentials !== null && isSelfSignedCertificate(credentials.cert);
    const protocol = credentials ? 'HTTPS' : 'HTTP';
    const server = credentials ? Https.createServer({ ...credentials, ...SERVER_TLS_OPTIONS }, this.app) : Http.createServer(this.app);
    server.once('error', (error: Error) => {
      this.logger.error(`Could not start server on port ${this.port}: ${error.message}`);
    });
    const generation = ++this.serverGeneration;
    server.listen(this.port, () => {
      if (generation !== this.serverGeneration) return;
      this.logger.info(`OIBus web server started on ${this.port} (${protocol})`);
      this.servesTrustedHttps = credentials !== null && !selfSigned;
      this.servesSelfSignedHttps = selfSigned;
      // the certificate of the web server only, not its chain: browsers may not use the authorities it holds
      this.servedCertificateExpiry = credentials && DateTime.fromISO(readTrustedCertificate(credentials.cert).expiry);
      this.oIBusService.recordWebServerServed(
        credentials ? { protocol: 'https', certificateId: this._settings.https.certificateId!, selfSigned } : { protocol: 'http' }
      );
      if (!credentials) {
        this.logger.warn(
          'The web server serves HTTP: passwords, tokens and data cross the network in clear. Enable HTTPS in the web server ' +
            'settings, unless a reverse proxy serves OIBus over HTTPS'
        );
      } else if (selfSigned) {
        this.logger.warn(
          'The web server serves HTTPS with a self-signed certificate: browsers warn about it and cannot tell this OIBus from ' +
            'another server. Import a certificate issued by a certification authority your browsers trust, with its private ' +
            'key, and select it in the web server settings'
        );
        if (this._settings.strictTransportSecurity) {
          this.logger.warn(STRICT_TRANSPORT_SECURITY_NOT_SENT);
        }
      }
    });
    this.webServer = server;
  }

  /** How long the browsers remember Strict-Transport-Security, in seconds: 0 when it is not sent */
  private getStrictTransportSecurityMaxAge(): number {
    if (!this._settings.strictTransportSecurity || !this.servesTrustedHttps || !this.servedCertificateExpiry) {
      return 0;
    }
    return Math.min(STRICT_TRANSPORT_SECURITY_MAX_AGE, Math.floor(this.servedCertificateExpiry.diffNow('seconds').seconds));
  }

  /**
   * The certificate and private key to serve HTTPS with, or null to serve HTTP. When HTTPS is enabled but its certificate
   * can't be loaded anymore (e.g. it was deleted from the store since the settings were saved), the web server falls back to HTTP:
   * the UI must stay reachable to fix the settings.
   */
  private getHttpsCredentials(): { cert: string; key: string } | null {
    if (!this._settings.https.enabled) return null;
    try {
      return this.oIBusService.getWebServerCredentials(this._settings.https);
    } catch (error: unknown) {
      this.logger.error(`Could not load the HTTPS certificate, the web server falls back to HTTP: ${(error as Error).message}`);
      return null;
    }
  }

  async stop(): Promise<void> {
    if (!this.webServer) return;
    this.serverGeneration++;
    this.oIBusService.recordWebServerServed(null);
    this.servesTrustedHttps = false;
    this.servesSelfSignedHttps = false;
    this.servedCertificateExpiry = null;

    try {
      this.webServer.closeAllConnections();
      await new Promise<void>(resolve => {
        // Fallback in case close() never calls back, cleared otherwise so it doesn't keep the process alive 5 more seconds
        const timeout = setTimeout(() => resolve(), 5000);
        this.webServer!.close(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } catch (error) {
      this.logger.error(error);
    }
  }
}

const toAllowLists = (settings: EngineSettings['webServer']): { webServer: AddressAllowList; contentEndpoint: AddressAllowList } => ({
  webServer: new AddressAllowList(settings.allowedAddresses.map(allowed => allowed.address)),
  contentEndpoint: new AddressAllowList(settings.contentEndpoint.allowedAddresses.map(allowed => allowed.address))
});

const toContentBodyParser = (settings: EngineSettings['webServer']): express.RequestHandler =>
  bodyParser.json({ limit: settings.contentEndpoint.maxContentSize * MEBIBYTE, strict: true });
