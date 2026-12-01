import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { AuthTokenDuration, WebServerCertificateSource } from '@oibus/shared/domain/engine.model';

import { CertificateCreator } from '../../certificates/certificate-creator.service';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { SelectOrCreateComponent } from '../../shared/form/select-or-create/select-or-create.component';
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
  selector: 'oib-edit-engine-web-server-modal',
  templateUrl: './edit-engine-web-server-modal.component.html',
  styleUrl: './edit-engine-web-server-modal.component.scss',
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

  readonly certificateSourceOptions: Array<{ value: WebServerCertificateSource; labelKey: string }> = [
    { value: 'store', labelKey: 'engine.web-server-settings.certificate-sources.store' },
    { value: 'file', labelKey: 'engine.web-server-settings.certificate-sources.file' }
  ];

  // HTTPS presents a certificate with its private key, meant for authenticating OIBus as a server
  readonly certificates = toSignal(this.certificateService.list().pipe(map(certificates => certificates.filter(isServerCertificate))), {
    initialValue: []
  });

  readonly form = this.fb.group({
    port: [null as number | null, Validators.required],
    authTokenDuration: ['7d' as AuthTokenDuration, Validators.required],
    httpsEnabled: [false as boolean],
    certificateSource: ['store' as WebServerCertificateSource],
    certificateId: [null as string | null, Validators.required],
    certificatePath: [null as string | null, Validators.required],
    privateKeyPath: [null as string | null, Validators.required],
    allowedAddresses: allowedAddressesForm(this.fb),
    contentEndpointEnabled: [false as boolean],
    contentEndpointAllowedAddresses: allowedAddressesForm(this.fb)
  });

  /** Signals of the controls showing the https fields, for the template (the form is also patched by `initialize()`) */
  readonly httpsEnabled = toSignal(this.form.controls.httpsEnabled.valueChanges, { initialValue: this.form.controls.httpsEnabled.value });
  readonly certificateSource = toSignal(this.form.controls.certificateSource.valueChanges, {
    initialValue: this.form.controls.certificateSource.value
  });
  readonly contentEndpointEnabled = toSignal(this.form.controls.contentEndpointEnabled.valueChanges, {
    initialValue: this.form.controls.contentEndpointEnabled.value
  });
  /** OIBus started with the ignoreIpFilters option does not check the allowed addresses */
  readonly ignoreAllowedAddresses = toSignal(this.engineService.getInfo().pipe(map(info => info.ignoreIpFilters)), { initialValue: false });

  constructor() {
    this.updateHttpsControls();
    this.form.controls.httpsEnabled.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateHttpsControls());
    this.form.controls.certificateSource.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateHttpsControls());
    this.updateContentEndpointControls();
    this.form.controls.contentEndpointEnabled.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.updateContentEndpointControls());
  }

  initialize(settings: EngineSettingsDTO) {
    const https = settings.webServer.https;
    this.form.patchValue({
      port: settings.webServer.port,
      authTokenDuration: settings.webServer.authTokenDuration,
      httpsEnabled: https.enabled,
      certificateSource: https.certificateSource,
      certificateId: https.certificateId,
      certificatePath: https.certificatePath,
      privateKeyPath: https.privateKeyPath,
      contentEndpointEnabled: settings.webServer.contentEndpoint.enabled
    });
    setAllowedAddresses(this.fb, this.form.controls.allowedAddresses, settings.webServer.allowedAddresses);
    setAllowedAddresses(this.fb, this.form.controls.contentEndpointAllowedAddresses, settings.webServer.contentEndpoint.allowedAddresses);
    // the addresses just set are enabled
    this.updateContentEndpointControls();
  }

  /** Only the certificate fields of the selected source are validated, and only when https is enabled */
  private updateHttpsControls() {
    const { httpsEnabled, certificateSource, certificateId, certificatePath, privateKeyPath } = this.form.controls;
    const fromStore = httpsEnabled.value && certificateSource.value === 'store';
    const fromFile = httpsEnabled.value && certificateSource.value === 'file';
    if (httpsEnabled.value) {
      certificateSource.enable({ emitEvent: false });
    } else {
      certificateSource.disable({ emitEvent: false });
    }
    for (const [control, enabled] of [
      [certificateId, fromStore],
      [certificatePath, fromFile],
      [privateKeyPath, fromFile]
    ] as const) {
      if (enabled) {
        control.enable();
      } else {
        control.disable();
      }
    }
  }

  /** The addresses allowed on the content endpoints are kept, but only validated when they are enabled */
  private updateContentEndpointControls() {
    const { contentEndpointEnabled, contentEndpointAllowedAddresses } = this.form.controls;
    if (contentEndpointEnabled.value) {
      contentEndpointAllowedAddresses.enable();
    } else {
      contentEndpointAllowedAddresses.disable();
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
      certificateSource,
      certificateId,
      certificatePath,
      privateKeyPath,
      contentEndpointEnabled
    } = this.form.getRawValue();
    this.engineService
      .updateEngineWebServer({
        port: port!,
        authTokenDuration,
        https: {
          enabled: httpsEnabled,
          certificateSource,
          certificateId: certificateId || null,
          certificatePath: certificatePath || null,
          privateKeyPath: privateKeyPath || null
        },
        allowedAddresses: toAllowedAddresses(this.form.controls.allowedAddresses),
        contentEndpoint: {
          enabled: contentEndpointEnabled,
          allowedAddresses: toAllowedAddresses(this.form.controls.contentEndpointAllowedAddresses)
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
