import { HttpClient, HttpStatusCode } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable, shareReplay, tap } from 'rxjs';

import {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineSettingsDTO,
  EngineSettingsUpdateResultDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO,
  OIBusInfo,
  RegistrationSettingsCommandDTO,
  RegistrationSettingsDTO
} from '@oibus/shared/api/engine.model';
import { ServerTrustCommandDTO } from '@oibus/shared/api/server-identity.model';
import { EngineMetrics, OIBusConnectionTestResult } from '@oibus/shared/domain/engine.model';
import {
  CertificateAuthoritiesDTO,
  DataFlowLinkDTO,
  EngineMemoryDumpDTO,
  HomeMetrics,
  SecurityWarningCommandDTO,
  SecurityWarningDTO
} from '@oibus/shared/internal/engine.model';
import { ServerIdentityReviewDTO, ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';

import { ignoreErrorUnlessStatusIs } from '../shared/error-interceptor.service';
import { CertificateService } from './certificate.service';

/**
 * Service used to interact with the backend for CRUD operations on the engine settings
 */
@Service()
export class EngineService {
  private readonly http = inject(HttpClient);
  private readonly certificateService = inject(CertificateService);

  /**
   * Get the engine settings
   */
  getEngineSettings(): Observable<EngineSettingsDTO> {
    return this.http.get<EngineSettingsDTO>(`/api/engine`);
  }

  /**
   * Update the selected external source
   * @param command - the new values of the engine settings
   * @returns Information about whether a redirect is needed due to port change
   */
  updateEngineSettings(command: EngineSettingsCommandDTO): Observable<EngineSettingsUpdateResultDTO> {
    return this.http.put<EngineSettingsUpdateResultDTO>(`/api/engine`, command);
  }

  updateEngineGeneral(command: EngineGeneralCommandDTO): Observable<void> {
    return this.http.put<void>(`/api/engine/general`, command);
  }

  updateEngineWebServer(command: EngineWebServerCommandDTO): Observable<EngineSettingsUpdateResultDTO> {
    return this.http.put<EngineSettingsUpdateResultDTO>(`/api/engine/web-server`, command);
  }

  updateEngineProxy(command: EngineProxyCommandDTO): Observable<void> {
    return this.http
      .put<void>(`/api/engine/proxy`, command)
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command.forward?.serverTrust)));
  }

  /**
   * Tests the connection to the upstream proxy of the proxy settings (not saved yet): the result carries the identity it
   * presents when its certificate does not validate
   */
  testUpstreamProxy(command: EngineProxyCommandDTO): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/engine/proxy/test-upstream`, command, {
      params: { withServerIdentity: true }
    });
  }

  /** Tests the export of the logs to Loki, giving the identity of an https:// Loki server whose certificate does not validate */
  testLoki(command: EngineLoggerCommandDTO): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/engine/logger/test-loki`, command, {
      params: { withServerIdentity: true }
    });
  }

  testSyslog(command: EngineLoggerCommandDTO): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/engine/logger/test-syslog`, command, {
      params: { withServerIdentity: true }
    });
  }

  updateEngineTransformation(command: EngineTransformationCommandDTO): Observable<void> {
    return this.http.put<void>(`/api/engine/transformation`, command);
  }

  updateEngineLogger(command: EngineLoggerCommandDTO): Observable<void> {
    return this.http.put<void>(`/api/engine/logger`, command);
  }

  /**
   * Reset the Engine metrics
   */
  resetEngineMetrics(): Observable<void> {
    return this.http.post<void>(`/internal/api/engine/metrics/reset`, null);
  }

  /**
   * Get the current Engine metrics. Polled in the background, so only an expired session is notified
   */
  getEngineMetrics(): Observable<EngineMetrics> {
    return this.http.get<EngineMetrics>(`/api/engine/metrics`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /**
   * Get the metrics displayed on the home page. Polled in the background, so only an expired session is notified
   */
  getHomeMetrics(): Observable<HomeMetrics> {
    return this.http.get<HomeMetrics>(`/internal/api/engine/home-metrics`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /**
   * The data flow shown on the home page: for each enabled north, the sources it takes data from through its transformers
   */
  getDataFlow(): Observable<Array<DataFlowLinkDTO>> {
    return this.http.get<Array<DataFlowLinkDTO>>(`/internal/api/engine/data-flow`);
  }

  /**
   * Get what refuses its server until a user reviews its identity and trusts it. Polled in the background, so only an
   * expired session is notified
   */
  getServerIdentityReviews(): Observable<Array<ServerIdentityReviewDTO>> {
    return this.http.get<Array<ServerIdentityReviewDTO>>(`/internal/api/engine/server-identity-reviews`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /** The certification authorities the standard validation of the certificate of a server trusts */
  getCertificateAuthorities(): Observable<CertificateAuthoritiesDTO> {
    return this.http.get<CertificateAuthoritiesDTO>(`/internal/api/engine/certificate-authorities`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /**
   * Get the security warnings of the engine, each telling whether the current user ignores it. Read in the background, so
   * only an expired session is notified
   */
  getSecurityWarnings(): Observable<Array<SecurityWarningDTO>> {
    return this.http.get<Array<SecurityWarningDTO>>(`/internal/api/engine/security-warnings`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /** Hide a security warning from the current user, for the certificate it is about */
  ignoreSecurityWarning(command: SecurityWarningCommandDTO): Observable<void> {
    return this.http.post<void>(`/internal/api/engine/security-warnings/ignore`, command);
  }

  /** Show again to the current user a security warning they ignored */
  restoreSecurityWarning(command: SecurityWarningCommandDTO): Observable<void> {
    return this.http.post<void>(`/internal/api/engine/security-warnings/restore`, command);
  }

  restart(): Observable<void> {
    return this.http.post<void>('/api/engine/restart', null);
  }

  dumpMemory(): Observable<EngineMemoryDumpDTO> {
    return this.http.post<EngineMemoryDumpDTO>('/internal/api/engine/memory-dump', null);
  }

  readonly info$: Observable<OIBusInfo> = this.http.get<OIBusInfo>('/api/engine/info').pipe(shareReplay(1));

  getInfo(): Observable<OIBusInfo> {
    return this.info$;
  }

  fetchInfo(): Observable<OIBusInfo> {
    return this.http.get<OIBusInfo>('/api/engine/info');
  }

  getRegistrationSettings(): Observable<RegistrationSettingsDTO> {
    return this.http.get<RegistrationSettingsDTO>(`/api/oianalytics/registration`);
  }

  /**
   * Register OIAnalytics (generate 6 characters code)
   */
  register(command: RegistrationSettingsCommandDTO): Observable<void> {
    return this.http
      .post<void>(`/api/oianalytics/register`, command)
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command.serverTrust)));
  }

  /**
   * Edit registration permissions and intervals
   */
  editRegistrationSettings(command: RegistrationSettingsCommandDTO): Observable<void> {
    return this.http
      .put<void>(`/api/oianalytics/registration`, command)
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command.serverTrust)));
  }

  /**
   * Test connection to OIAnalytics with the provided settings: the result carries the identity OIAnalytics presents when its
   * certificate does not validate (the connection is then not tested further)
   */
  testOIAnalyticsConnection(command: RegistrationSettingsCommandDTO): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/oianalytics/registration/test-connection`, command, {
      params: { withServerIdentity: true }
    });
  }

  /** The trust of the registration in the identity of OIAnalytics, with the identity it refused at its last request */
  getRegistrationServerTrust(): Observable<ServerTrustStateDTO> {
    return this.http.get<ServerTrustStateDTO>(`/internal/api/oianalytics/registration/server-trust`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /** Trusts the identity OIAnalytics presents, when it has this fingerprint */
  trustRegistrationServerIdentity(fingerprint: string): Observable<void> {
    return this.http
      .post<void>(`/internal/api/oianalytics/registration/server-trust`, { fingerprint })
      .pipe(tap(() => this.certificateService.refreshList()));
  }

  /**
   * The certificate of an identity trusted in the form (of OIAnalytics, or of the upstream proxy) is added to the store with
   * the settings
   */
  private refreshCertificatesWhenTrusting(serverTrust: ServerTrustCommandDTO | undefined) {
    if (serverTrust?.identity) {
      this.certificateService.refreshList();
    }
  }

  unregister(): Observable<void> {
    return this.http.post<void>(`/api/oianalytics/unregister`, null);
  }
}
