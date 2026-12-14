import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, merge } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { EngineProxyCommandDTO, EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { isHttpsProxyUrl, PROXY_URL_PATTERN } from '@oibus/shared/connector/proxy.model';
import { ANY_DESTINATION_HOST } from '@oibus/shared/domain/engine.model';
import {
  PresentedServerIdentity,
  SERVER_CERTIFICATE_VALIDATIONS,
  ServerCertificateValidation,
  ServerIdentity
} from '@oibus/shared/domain/server-identity.model';

import { CertificateCreator } from '../../certificates/certificate-creator.service';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { extractErrorMessage } from '../../shared/extract-error-message';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { SelectOrCreateComponent } from '../../shared/form/select-or-create/select-or-create.component';
import { NotificationService } from '../../shared/notification.service';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { ServerIdentityComponent } from '../../shared/server-trust/server-identity/server-identity.component';
import {
  AllowedAddressesComponent,
  allowedAddressesForm,
  setAllowedAddresses,
  toAllowedAddresses
} from '../allowed-addresses/allowed-addresses.component';
import {
  AllowedDestinationsComponent,
  allowedDestinationsForm,
  setAllowedDestinations,
  toAllowedDestinations
} from '../allowed-destinations/allowed-destinations.component';

/** The port of a proxy server enabled without one */
export const DEFAULT_PROXY_PORT = 9000;

/** Whether HTTPS can be served with a certificate: active, presented as a server */
function isServerCertificate(certificate: CertificateDTO): boolean {
  return certificate.status === 'active' && certificate.format === 'x509' && certificate.purposes.includes('server-authentication');
}

/** Whether the certificate of the upstream proxy can be validated against a certificate: an active X.509 certificate trusted */
function isTrustedCertificate(certificate: CertificateDTO): boolean {
  return certificate.status === 'active' && certificate.format === 'x509' && certificate.purposes.includes('trust');
}

@Component({
  selector: 'oi-edit-engine-proxy-modal',
  templateUrl: './edit-engine-proxy-modal.component.html',
  styleUrl: './edit-engine-proxy-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    TranslateDirective,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    AllowedAddressesComponent,
    AllowedDestinationsComponent,
    SelectOrCreateComponent,
    SaveButtonComponent,
    ServerIdentityComponent
  ]
})
export class EditEngineProxyModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly certificateService = inject(CertificateService);
  private readonly notificationService = inject(NotificationService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly certificateCreator = inject(CertificateCreator);
  /** Generates or imports a certificate presented as a server */
  readonly serverCertificateCreator = this.certificateCreator.creatorFor({ purpose: 'server-authentication' }, isServerCertificate);
  /** Imports a certificate trusted to validate the certificate of the upstream proxy */
  readonly trustedCertificateCreator = this.certificateCreator.creatorFor({ purpose: 'trust' }, isTrustedCertificate);
  readonly certificateValidations = SERVER_CERTIFICATE_VALIDATIONS;

  // HTTPS presents a certificate with its private key, meant for authenticating OIBus as a server
  readonly serverCertificates = toSignal(
    this.certificateService.list().pipe(map(certificates => certificates.filter(isServerCertificate))),
    {
      initialValue: []
    }
  );
  // the certificate of the upstream proxy is validated against a certificate OIBus trusts, which has no private key
  readonly trustedCertificates = toSignal(
    this.certificateService.list().pipe(map(certificates => certificates.filter(isTrustedCertificate))),
    { initialValue: [] }
  );

  readonly form = this.fb.group({
    proxyEnabled: [false as boolean, Validators.required],
    proxyPort: [DEFAULT_PROXY_PORT as number | null, Validators.required],
    httpsEnabled: [false as boolean],
    certificateId: [{ value: null as string | null, disabled: true }, Validators.required],
    // clients authenticate to use the proxy server
    proxyUsername: [null as string | null, Validators.required],
    proxyPassword: [null as string | null],
    forwardProxyEnabled: [false as boolean],
    // an http:// or https:// URL, as the URL of the proxy of the connectors
    forwardProxyUrl: [null as string | null, [Validators.required, Validators.pattern(PROXY_URL_PATTERN)]],
    forwardProxyCertificateValidation: ['standard' as ServerCertificateValidation, Validators.required],
    forwardProxyTrustedCertificateId: [{ value: null as string | null, disabled: true }, Validators.required],
    forwardProxyUsername: [null as string | null],
    forwardProxyPassword: [null as string | null],
    allowedAddresses: allowedAddressesForm(this.fb),
    allowedDestinations: allowedDestinationsForm(this.fb)
  });

  /** Signals of the controls showing fields, for the template (the form is also patched by `initialize()`) */
  readonly proxyEnabled = toSignal(this.form.controls.proxyEnabled.valueChanges, { initialValue: this.form.controls.proxyEnabled.value });
  readonly httpsEnabled = toSignal(this.form.controls.httpsEnabled.valueChanges, { initialValue: this.form.controls.httpsEnabled.value });
  readonly forwardProxyEnabled = toSignal(this.form.controls.forwardProxyEnabled.valueChanges, {
    initialValue: this.form.controls.forwardProxyEnabled.value
  });
  readonly forwardProxyCertificateValidation = toSignal(this.form.controls.forwardProxyCertificateValidation.valueChanges, {
    initialValue: this.form.controls.forwardProxyCertificateValidation.value
  });
  /** Whether OIBus reaches the upstream proxy with TLS: its certificate is only validated then (not with an `http://` URL) */
  readonly upstreamUsesTls = toSignal(this.form.controls.forwardProxyUrl.valueChanges.pipe(map(url => isHttpsProxyUrl(url))), {
    initialValue: false
  });
  /** OIBus started with the ignoreIpFilters option does not check the allowed addresses */
  readonly ignoreAllowedAddresses = toSignal(this.engineService.getInfo().pipe(map(info => info.ignoreIpFilters)), { initialValue: false });

  /** Whether the password saved, for the username of the form, is kept when left empty */
  readonly passwordSaved = signal(false);
  /** The username saved with a password (never sent back): another username needs its own password */
  private savedUsername: string | null = null;
  /** Whether the saved proxy server is enabled without authentication, as before it was required */
  readonly anonymousProxy = signal(false);
  /** Whether the destinations allow every host (`*`) */
  readonly everyDestination = toSignal(
    this.form.controls.allowedDestinations.valueChanges.pipe(
      map(destinations => destinations.some(destination => destination.host?.trim() === ANY_DESTINATION_HOST))
    ),
    { initialValue: false }
  );

  readonly testState = new ObservableState();
  readonly testSuccess = signal(false);
  readonly testError = signal<string | null>(null);
  /** The identity the upstream proxy presented at the last test when its certificate does not validate, to review and trust */
  readonly testServerIdentity = signal<PresentedServerIdentity | null>(null);
  /**
   * The identity of the upstream proxy trusted in the form, not saved yet: the tests trust it, and saving the settings adds
   * its certificate to the store and selects it. Dropped when the settings connect to another upstream proxy.
   */
  readonly trustedIdentity = signal<ServerIdentity | null>(null);
  private trustedEndpoint: string | null = null;
  /** The upstream proxy the last test connected to: the identity it presented is only reviewed for this one */
  private testedEndpoint: string | null = null;

  constructor() {
    this.form.controls.proxyEnabled.valueChanges.pipe(takeUntilDestroyed()).subscribe(enabled => {
      // a proxy server enabled again gets the default port back
      if (enabled && this.form.controls.proxyPort.value === null) {
        this.form.controls.proxyPort.setValue(DEFAULT_PROXY_PORT);
      }
      this.updateControls();
    });
    merge(
      this.form.controls.httpsEnabled.valueChanges,
      this.form.controls.forwardProxyEnabled.valueChanges,
      this.form.controls.forwardProxyUrl.valueChanges,
      this.form.controls.forwardProxyCertificateValidation.valueChanges
    )
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.updateControls());
    this.form.controls.proxyUsername.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updatePasswordValidators());
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.trustedIdentity() && this.endpoint() !== this.trustedEndpoint) {
        this.trustedIdentity.set(null);
      }
      if (this.testServerIdentity() && this.endpoint() !== this.testedEndpoint) {
        this.testServerIdentity.set(null);
      }
    });
    this.updateControls();
  }

  initialize(settings: EngineSettingsDTO) {
    const proxy = settings.proxyServer;
    this.form.patchValue({
      proxyEnabled: proxy.enabled,
      proxyPort: proxy.port ?? DEFAULT_PROXY_PORT,
      httpsEnabled: proxy.https.enabled,
      certificateId: proxy.https.certificateId,
      proxyUsername: proxy.username ?? null,
      proxyPassword: proxy.password ?? null,
      forwardProxyEnabled: proxy.forward.enabled,
      forwardProxyUrl: proxy.forward.url ?? null,
      forwardProxyCertificateValidation: proxy.forward.certificateValidation,
      forwardProxyTrustedCertificateId: proxy.forward.trustedCertificateId,
      forwardProxyUsername: proxy.forward.username ?? null,
      forwardProxyPassword: proxy.forward.password ?? null
    });
    setAllowedAddresses(this.fb, this.form.controls.allowedAddresses, proxy.allowedAddresses);
    setAllowedDestinations(this.fb, this.form.controls.allowedDestinations, proxy.allowedDestinations);
    // a username is saved with its password, which is never sent back: left empty, it is kept
    this.savedUsername = proxy.username || null;
    this.anonymousProxy.set(proxy.enabled && !proxy.username);
    // the addresses just set are enabled
    this.updateControls();
  }

  /**
   * Only the settings in use are enabled (and validated): the ones of the proxy server when it is enabled, its certificate
   * with HTTPS, the ones of the upstream proxy when forwarding to it, and the validation of its certificate with TLS. The
   * values of the others are kept, for the user to enable them again.
   */
  private updateControls() {
    const controls = this.form.controls;
    const enabled = controls.proxyEnabled.value;
    const forward = enabled && controls.forwardProxyEnabled.value;
    const tls = forward && isHttpsProxyUrl(controls.forwardProxyUrl.value);
    const toggle = (control: { enable(opts: object): void; disable(opts: object): void }, on: boolean) =>
      on ? control.enable({ emitEvent: false }) : control.disable({ emitEvent: false });
    toggle(controls.proxyPort, enabled);
    toggle(controls.httpsEnabled, enabled);
    toggle(controls.certificateId, enabled && controls.httpsEnabled.value);
    toggle(controls.proxyUsername, enabled);
    toggle(controls.proxyPassword, enabled);
    this.updatePasswordValidators();
    toggle(controls.forwardProxyEnabled, enabled);
    toggle(controls.forwardProxyUrl, forward);
    toggle(controls.forwardProxyUsername, forward);
    toggle(controls.forwardProxyPassword, forward);
    toggle(controls.forwardProxyCertificateValidation, tls);
    toggle(controls.forwardProxyTrustedCertificateId, tls && controls.forwardProxyCertificateValidation.value === 'trusted');
    toggle(controls.allowedAddresses, enabled);
    toggle(controls.allowedDestinations, enabled);
  }

  /** The saved password is kept when left empty, as long as the username is the one it was saved with */
  private updatePasswordValidators() {
    const password = this.form.controls.proxyPassword;
    this.passwordSaved.set(this.savedUsername !== null && this.form.controls.proxyUsername.value === this.savedUsername);
    password.setValidators(this.passwordSaved() ? null : Validators.required);
    password.updateValueAndValidity({ emitEvent: false });
  }

  /** Tests the connection to the upstream proxy, showing the identity it presents when its certificate does not validate */
  testUpstreamProxy() {
    // without trusted certificate selected yet, the test shows the certificate of the upstream proxy, to trust it
    const { forwardProxyUrl } = this.form.controls;
    if (forwardProxyUrl.invalid) {
      forwardProxyUrl.markAsTouched();
      return;
    }
    this.testSuccess.set(false);
    this.testError.set(null);
    this.testServerIdentity.set(null);
    this.testedEndpoint = this.endpoint();
    // only the upstream proxy is tested: the rest of the settings may still be in progress (e.g. HTTPS without certificate)
    this.engineService
      .testUpstreamProxy({ enabled: true, forward: this.buildCommand().forward })
      .pipe(this.testState.pendingUntilFinalization())
      .subscribe({
        next: result => {
          if (result.serverIdentity && result.serverIdentity.status !== 'trusted') {
            // the connection was not tested further: the user reviews the identity of the upstream proxy first
            this.testServerIdentity.set(result.serverIdentity);
            return;
          }
          this.testSuccess.set(true);
        },
        error: (httpError: HttpErrorResponse) => this.testError.set(extractErrorMessage(httpError))
      });
  }

  /** Trusts the identity the upstream proxy presented in the form (saved with the settings), and tests it again */
  trustServerIdentity(identity: ServerIdentity) {
    this.trustedIdentity.set(identity);
    this.trustedEndpoint = this.endpoint();
    this.testUpstreamProxy();
  }

  /** The upstream proxy the settings connect to, and how its certificate is validated */
  private endpoint(): string {
    const { forwardProxyUrl, forwardProxyCertificateValidation, forwardProxyTrustedCertificateId } = this.form.getRawValue();
    return JSON.stringify([forwardProxyUrl, forwardProxyCertificateValidation, forwardProxyTrustedCertificateId]);
  }

  private buildCommand(): EngineProxyCommandDTO {
    const formValue = this.form.getRawValue();
    const controls = this.form.controls;
    const forwardActive = formValue.proxyEnabled && formValue.forwardProxyEnabled;
    // the settings not in use (HTTPS of a disabled proxy server, validation of an upstream proxy without TLS) are left out:
    // the saved ones are kept, for the user to enable them again
    const certificateValidation = controls.forwardProxyCertificateValidation.enabled
      ? {
          certificateValidation: formValue.forwardProxyCertificateValidation,
          trustedCertificateId:
            formValue.forwardProxyCertificateValidation === 'trusted' ? formValue.forwardProxyTrustedCertificateId : null
        }
      : {};
    return {
      enabled: formValue.proxyEnabled,
      port: formValue.proxyEnabled ? formValue.proxyPort : null,
      username: formValue.proxyEnabled ? formValue.proxyUsername || null : null,
      password: formValue.proxyEnabled ? formValue.proxyPassword || null : null,
      ...(formValue.proxyEnabled ? { https: { enabled: formValue.httpsEnabled, certificateId: formValue.certificateId || null } } : {}),
      forward: {
        enabled: forwardActive,
        url: forwardActive ? formValue.forwardProxyUrl! : undefined,
        ...certificateValidation,
        username: forwardActive ? formValue.forwardProxyUsername || null : null,
        password: forwardActive ? formValue.forwardProxyPassword || null : null,
        ...(forwardActive && this.trustedIdentity() ? { serverTrust: { identity: this.trustedIdentity()! } } : {})
      },
      allowedAddresses: toAllowedAddresses(this.form.controls.allowedAddresses),
      allowedDestinations: toAllowedDestinations(this.form.controls.allowedDestinations)
    };
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    this.engineService.updateEngineProxy(this.buildCommand()).subscribe(() => {
      this.notificationService.success('engine.updated');
      this.modal.close();
    });
  }

  cancel() {
    this.modal.dismiss();
  }
}
