import { HttpClient, HttpParams, HttpStatusCode } from '@angular/common/http';
import { inject, Service, signal } from '@angular/core';

import { BehaviorSubject, map, Observable, shareReplay, switchMap } from 'rxjs';
import { catchError, tap } from 'rxjs/operators';

import {
  CertificateAuthorityDTO,
  CertificateCommandDTO,
  CertificateDTO,
  CertificateExportFormat,
  CertificateRevokeCommandDTO,
  SshHostKeyImportCommandDTO
} from '@oibus/shared/api/certificate.model';
import { CertificatePurpose } from '@oibus/shared/domain/certificate.model';

import { ignoreErrorIfStatusIs, rethrowServerMessage } from '../shared/error-interceptor.service';
import { DownloadService } from './download.service';

const ENDPOINT = '/api/certificates';

/**
 * Service used to interact with the backend for CRUD operations on Certificates
 */
@Service()
export class CertificateService {
  private readonly http = inject(HttpClient);
  private readonly downloadService = inject(DownloadService);

  private readonly listTrigger$ = new BehaviorSubject<void>(undefined);
  private readonly list$ = this.listTrigger$.pipe(
    switchMap(() => this.http.get<Array<CertificateDTO>>(ENDPOINT)),
    // the entries revoking a certification authority of Node.js or of the operating system are shown with it (see
    // `listAuthorities`): neither in the store list nor in a certificate field
    map(certificates => certificates.filter(certificate => certificate.origin === 'oibus')),
    shareReplay(1)
  );
  // not shared: loaded again each time the store is shown, for the servers reached and the trust of the operating system
  // to be current (the engine settings change it)
  private readonly authorities$ = this.listTrigger$.pipe(
    switchMap(() => this.http.get<Array<CertificateAuthorityDTO>>(`${ENDPOINT}/authorities`))
  );
  private readonly createdCertificates = signal<Array<CertificateDTO>>([]);

  /**
   * The certificates created or imported since the application was loaded, until deleted: the lists loaded before do
   * not have them
   */
  readonly created = this.createdCertificates.asReadonly();

  /**
   * Get the certificates
   */
  list(): Observable<Array<CertificateDTO>> {
    return this.list$;
  }

  /**
   * Loads the certificates again, after a request which may have added one to the store: trusting the identity of a server
   * adds its certificate to the store
   */
  refreshList() {
    this.listTrigger$.next();
  }

  findById(certificateId: string): Observable<CertificateDTO> {
    return this.http.get<CertificateDTO>(`${ENDPOINT}/${certificateId}`);
  }

  create(command: CertificateCommandDTO): Observable<CertificateDTO> {
    return this.http.post<CertificateDTO>(`${ENDPOINT}`, command).pipe(tap(certificate => this.onCreated(certificate)));
  }

  update(certificateId: string, command: CertificateCommandDTO) {
    return this.http.put<void>(`${ENDPOINT}/${certificateId}`, command).pipe(
      tap(() => {
        this.createdCertificates.update(certificates =>
          certificates.map(certificate =>
            certificate.id === certificateId
              ? {
                  ...certificate,
                  name: command.name,
                  description: command.description,
                  purposes: command.purposes ?? certificate.purposes
                }
              : certificate
          )
        );
        this.listTrigger$.next();
      })
    );
  }

  delete(certificateId: string) {
    return this.http.delete<void>(`${ENDPOINT}/${certificateId}`).pipe(
      tap(() => {
        this.createdCertificates.update(certificates => certificates.filter(certificate => certificate.id !== certificateId));
        this.listTrigger$.next();
      })
    );
  }

  /**
   * Revokes a certificate: it stays in the store, but is never presented nor trusted any more. The server message is
   * rethrown for the revocation modal to show it (a certificate the web server or the registration uses cannot be revoked).
   */
  revoke(certificateId: string, command: CertificateRevokeCommandDTO): Observable<void> {
    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);
    return this.http.post<void>(`${ENDPOINT}/${certificateId}/revoke`, command, { context }).pipe(
      tap(() => this.listTrigger$.next()),
      catchError(rethrowServerMessage)
    );
  }

  /**
   * The certification authorities of Node.js and of the operating system, loaded at each subscription, and again with the
   * certificates while subscribed (a revocation or a reinstatement changes them)
   */
  listAuthorities(): Observable<Array<CertificateAuthorityDTO>> {
    return this.authorities$;
  }

  /**
   * Revokes a certification authority of Node.js or of the operating system in OIBus: an entry of the store revokes it,
   * reinstated with `reinstate`. The server message is rethrown for the revocation modal to show it (the registration
   * reaches OIAnalytics through it...).
   */
  revokeAuthority(fingerprint: string, command: CertificateRevokeCommandDTO): Observable<void> {
    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);
    return this.http.post<void>(`${ENDPOINT}/authorities/${encodeURIComponent(fingerprint)}/revoke`, command, { context }).pipe(
      tap(() => this.listTrigger$.next()),
      catchError(rethrowServerMessage)
    );
  }

  /**
   * Exports a certification authority of Node.js or of the operating system, PEM
   */
  exportAuthority(fingerprint: string, filename: string): Observable<void> {
    return this.http
      .get(`${ENDPOINT}/authorities/${encodeURIComponent(fingerprint)}/export`, { responseType: 'blob', observe: 'response' })
      .pipe(map(response => this.downloadService.download(response, filename)));
  }

  /**
   * Reinstates a certificate revoked by mistake
   */
  reinstate(certificateId: string): Observable<void> {
    return this.http.post<void>(`${ENDPOINT}/${certificateId}/reinstate`, null).pipe(tap(() => this.listTrigger$.next()));
  }

  /**
   * Adds the host key of an SSH server to the store, as a trusted entry. The server message is rethrown for the import
   * modal to show it (a key that cannot be read...).
   */
  importSshHostKey(command: SshHostKeyImportCommandDTO): Observable<CertificateDTO> {
    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);
    return this.http.post<CertificateDTO>(`${ENDPOINT}/ssh-host-keys`, command, { context }).pipe(
      tap(certificate => this.onCreated(certificate)),
      catchError(rethrowServerMessage)
    );
  }

  /**
   * Import a certificate from a certificate file, a private key file and an optional CA chain file
   * @param command.purposes the purposes of a certificate imported with its private key: read from its extended key usages
   * when null
   */
  importCertificate(
    command: { name: string; description: string; privateKeyPassphrase: string | null; purposes: Array<CertificatePurpose> | null },
    // Without private key, the certificate is imported as trusted (a certification authority, or the certificate of a server)
    files: { certificate: File; privateKey: File | null; certificateChain: File | null }
  ): Observable<CertificateDTO> {
    const formData = new FormData();
    formData.set('certificate', files.certificate);
    if (files.privateKey) {
      formData.set('privateKey', files.privateKey);
    }
    if (files.certificateChain) {
      formData.set('certificateChain', files.certificateChain);
    }
    formData.set('name', command.name);
    formData.set('description', command.description);
    if (command.privateKeyPassphrase) {
      formData.set('privateKeyPassphrase', command.privateKeyPassphrase);
    }
    if (command.purposes?.length) {
      formData.set('purposes', command.purposes.join(','));
    }

    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);
    return this.http.post<CertificateDTO>(`${ENDPOINT}/import`, formData, { context }).pipe(
      tap(certificate => this.onCreated(certificate)),
      catchError(rethrowServerMessage)
    );
  }

  /**
   * Export a certificate (and optionally its CA chain) in the given format
   */
  exportCertificate(certificateId: string, format: CertificateExportFormat, includeChain: boolean, filename: string): Observable<void> {
    const params = new HttpParams().set('format', format).set('includeChain', includeChain);
    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);

    return this.http.get(`${ENDPOINT}/${certificateId}/export`, { params, context, responseType: 'blob', observe: 'response' }).pipe(
      map(response => this.downloadService.download(response, filename)),
      catchError(rethrowServerMessage)
    );
  }

  /**
   * Export the encrypted private key of a certificate
   */
  exportPrivateKey(certificateId: string, passphrase: string, filename: string): Observable<void> {
    const context = ignoreErrorIfStatusIs(HttpStatusCode.BadRequest, HttpStatusCode.NotFound);
    return this.http
      .post(`${ENDPOINT}/${certificateId}/export/private-key`, { passphrase }, { context, responseType: 'blob', observe: 'response' })
      .pipe(
        map(response => this.downloadService.download(response, filename)),
        catchError(rethrowServerMessage)
      );
  }

  private onCreated(certificate: CertificateDTO) {
    this.createdCertificates.update(certificates => [...certificates, certificate]);
    this.listTrigger$.next();
  }
}
