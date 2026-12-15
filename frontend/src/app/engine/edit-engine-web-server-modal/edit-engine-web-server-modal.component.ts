import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { AuthTokenDuration, CONTENT_ENDPOINT_MAX_CONTENT_SIZE, CONTENT_ENDPOINT_MAX_FILE_SIZE } from '@oibus/shared/domain/engine.model';

import { CertificateCreator } from '../../certificates/certificate-creator.service';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { SelectOrCreateComponent } from '../../shared/form/select-or-create/select-or-create.component';
import { positiveInteger } from '../../shared/form/validators';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { PortRedirectModalComponent } from '../../shared/port-redirect-modal/port-redirect-modal.component';
import {
  AllowedAddressesComponent,
  allowedAddressesForm,
  setAllowedAddresses,
  toAllowedAddresses
} from '../allowed-addresses/allowed-addresses.component';

/** Whether HTTPS can be served with a certificate: active, presented as a server */
function isServerCertificate(certificate: CertificateDTO): boolean {
  return certificate.status === 'active' && certificate.format === 'x509' && certificate.purposes.includes('server-authentication');
}

@Component({
  selector: 'oi-edit-engine-web-server-modal',
  templateUrl: './edit-engine-web-server-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    TranslateDirective,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    SelectOrCreateComponent,
    AllowedAddressesComponent
  ]
})
export class EditEngineWebServerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly certificateService = inject(CertificateService);
  private readonly notificationService = inject(NotificationService);
  private readonly modalService = inject(ModalService);
  private readonly fb = inject(NonNullableFormBuilder);
  /** Generates or imports a certificate presented as a server */
  readonly certificateCreator = inject(CertificateCreator).creatorFor({ purpose: 'server-authentication' }, isServerCertificate);

  readonly authTokenDurationOptions: Array<{ value: AuthTokenDuration; labelKey: string }> = [
    { value: '1h', labelKey: 'engine.web-server-settings.auth-token-duration-options.1h' },
    { value: '6h', labelKey: 'engine.web-server-settings.auth-token-duration-options.6h' },
    { value: '1d', labelKey: 'engine.web-server-settings.auth-token-duration-options.1d' },
    { value: '3d', labelKey: 'engine.web-server-settings.auth-token-duration-options.3d' },
    { value: '7d', labelKey: 'engine.web-server-settings.auth-token-duration-options.7d' },
    { value: '14d', labelKey: 'engine.web-server-settings.auth-token-duration-options.14d' },
    { value: '30d', labelKey: 'engine.web-server-settings.auth-token-duration-options.30d' }
  ];

  // HTTPS presents a certificate with its private key, meant for authenticating OIBus as a server
  readonly certificates = toSignal(this.certificateService.list().pipe(map(certificates => certificates.filter(isServerCertificate))), {
    initialValue: []
  });

  readonly form = this.fb.group({
    port: [null as number | null, Validators.required],
    authTokenDuration: ['7d' as AuthTokenDuration, Validators.required],
    httpsEnabled: [false as boolean],
    certificateId: [null as string | null, Validators.required],
    strictTransportSecurity: [false as boolean],
    allowedAddresses: allowedAddressesForm(this.fb),
    contentEndpointEnabled: [false as boolean],
    contentEndpointAllowedAddresses: allowedAddressesForm(this.fb),
    // In MiB
    contentEndpointMaxFileSize: [
      1024 as number | null,
      [Validators.required, positiveInteger, Validators.max(CONTENT_ENDPOINT_MAX_FILE_SIZE)]
    ],
    contentEndpointMaxContentSize: [
      20 as number | null,
      [Validators.required, positiveInteger, Validators.max(CONTENT_ENDPOINT_MAX_CONTENT_SIZE)]
    ]
  });

  /** Signals of the controls showing fields, for the template (the form is also patched by `initialize()`) */
  readonly httpsEnabled = toSignal(this.form.controls.httpsEnabled.valueChanges, { initialValue: this.form.controls.httpsEnabled.value });
  readonly contentEndpointEnabled = toSignal(this.form.controls.contentEndpointEnabled.valueChanges, {
    initialValue: this.form.controls.contentEndpointEnabled.value
  });
  /** OIBus started with the ignoreIpFilters option does not check the allowed addresses */
  readonly ignoreAllowedAddresses = toSignal(this.engineService.getInfo().pipe(map(info => info.ignoreIpFilters)), { initialValue: false });

  constructor() {
    this.updateHttpsControls();
    this.form.controls.httpsEnabled.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateHttpsControls());
    this.updateContentEndpointControls();
    this.form.controls.contentEndpointEnabled.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateContentEndpointControls());
  }

  initialize(settings: EngineSettingsDTO) {
    const https = settings.webServer.https;
    this.form.patchValue({
      port: settings.webServer.port,
      authTokenDuration: settings.webServer.authTokenDuration,
      httpsEnabled: https.enabled,
      certificateId: https.certificateId,
      strictTransportSecurity: settings.webServer.strictTransportSecurity,
      contentEndpointEnabled: settings.webServer.contentEndpoint.enabled,
      contentEndpointMaxFileSize: settings.webServer.contentEndpoint.maxFileSize,
      contentEndpointMaxContentSize: settings.webServer.contentEndpoint.maxContentSize
    });
    setAllowedAddresses(this.fb, this.form.controls.allowedAddresses, settings.webServer.allowedAddresses);
    setAllowedAddresses(this.fb, this.form.controls.contentEndpointAllowedAddresses, settings.webServer.contentEndpoint.allowedAddresses);
    // the addresses just set are enabled
    this.updateContentEndpointControls();
  }

  /** The certificate is kept, but only validated when https is enabled */
  private updateHttpsControls() {
    const { httpsEnabled, certificateId } = this.form.controls;
    if (httpsEnabled.value) {
      certificateId.enable();
    } else {
      certificateId.disable();
    }
  }

  /** The addresses allowed on the content endpoints and their size limits are kept, but only validated when they are enabled */
  private updateContentEndpointControls() {
    const { contentEndpointEnabled, contentEndpointAllowedAddresses, contentEndpointMaxFileSize, contentEndpointMaxContentSize } =
      this.form.controls;
    for (const control of [contentEndpointAllowedAddresses, contentEndpointMaxFileSize, contentEndpointMaxContentSize]) {
      if (contentEndpointEnabled.value) {
        control.enable();
      } else {
        control.disable();
      }
    }
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    const {
      port,
      authTokenDuration,
      httpsEnabled,
      certificateId,
      strictTransportSecurity,
      contentEndpointEnabled,
      contentEndpointMaxFileSize,
      contentEndpointMaxContentSize
    } = this.form.getRawValue();
    this.engineService
      .updateEngineWebServer({
        port: port!,
        authTokenDuration,
        https: { enabled: httpsEnabled, certificateId: certificateId || null },
        strictTransportSecurity,
        allowedAddresses: toAllowedAddresses(this.form.controls.allowedAddresses),
        contentEndpoint: {
          enabled: contentEndpointEnabled,
          allowedAddresses: toAllowedAddresses(this.form.controls.contentEndpointAllowedAddresses),
          maxFileSize: contentEndpointMaxFileSize!,
          maxContentSize: contentEndpointMaxContentSize!
        }
      })
      .subscribe(result => {
        if (result.needsRedirect && result.newPort && result.newProtocol) {
          this.modal.close();
          const redirectModal = this.modalService.open(PortRedirectModalComponent, { backdrop: 'static', keyboard: false });
          redirectModal.componentInstance.initialize(result.newPort, result.newProtocol);
        } else {
          this.notificationService.success('engine.updated');
          this.modal.close();
        }
      });
  }

  cancel() {
    this.modal.dismiss();
  }
}
