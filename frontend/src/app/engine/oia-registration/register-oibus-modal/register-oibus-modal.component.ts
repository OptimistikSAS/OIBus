import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, merge } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { RegistrationSettingsCommandDTO, RegistrationSettingsDTO } from '@oibus/shared/api/engine.model';
import { OIBusObjectAttribute } from '@oibus/shared/connector/form.model';
import { ProxySettings } from '@oibus/shared/connector/proxy.model';
import { CommandPermission, isClearTextUrl, usesTls } from '@oibus/shared/domain/engine.model';
import {
  PresentedServerIdentity,
  SERVER_CERTIFICATE_VALIDATIONS,
  ServerCertificateValidation,
  ServerIdentity
} from '@oibus/shared/domain/server-identity.model';

import { CertificateCreator } from '../../../certificates/certificate-creator.service';
import { CertificateService } from '../../../services/certificate.service';
import { EngineService } from '../../../services/engine.service';
import { extractErrorMessage } from '../../../shared/extract-error-message';
import { createProxyGroup } from '../../../shared/form/dynamic-form.builder';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { SelectOrCreateComponent } from '../../../shared/form/select-or-create/select-or-create.component';
import { trackControl } from '../../../shared/form/tracked-control';
import { NotificationService } from '../../../shared/notification.service';
import { ObservableState, SaveButtonComponent } from '../../../shared/save-button/save-button.component';
import { ServerIdentityComponent } from '../../../shared/server-trust/server-identity/server-identity.component';
import { serverEndpointOf } from '../../../shared/server-trust/server-trust';

export interface CommandPermissionGroup {
  key: string;
  permissions: ReadonlyArray<CommandPermission>;
}

/**
 * The permissions granted to OIAnalytics, grouped by what they put at risk.
 */
export const COMMAND_PERMISSION_GROUPS: ReadonlyArray<CommandPermissionGroup> = [
  { key: 'lifecycle', permissions: ['updateVersion', 'operate'] },
  { key: 'configuration', permissions: ['configureEngine', 'configureDataFlow', 'configureCustomCode'] },
  { key: 'security', permissions: ['manageAccess', 'manageCertificates', 'manageRegistration'] },
  { key: 'data', permissions: ['connectToDataSources', 'manageCache', 'diagnostics', 'setpoint'] }
];

/**
 * The settings of the connection to OIAnalytics shown as the settings of the connectors: its proxy, as their `proxy`
 * attribute (the URL, the credentials, and how the certificate of an `https://` proxy is validated)
 */
export const REGISTRATION_PROXY_SETTINGS: OIBusObjectAttribute = {
  type: 'object',
  key: 'proxySettings',
  translationKey: 'oia-module.registration.proxy',
  validators: [],
  enablingConditions: [],
  displayProperties: { visible: true, wrapInBox: false },
  attributes: [
    {
      type: 'proxy',
      key: 'proxy',
      translationKey: 'oia-module.registration.proxy',
      validators: [],
      displayProperties: { visible: true, wrapInBox: true }
    }
  ]
};

/** Whether the certificate of OIAnalytics can be validated against a certificate: an active X.509 certificate trusted */
function isTrustedCertificate(certificate: CertificateDTO): boolean {
  return certificate.status === 'active' && certificate.format === 'x509' && certificate.purposes.includes('trust');
}

@Component({
  selector: 'oi-register-oibus-modal',
  templateUrl: './register-oibus-modal.component.html',
  styleUrl: './register-oibus-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    ReactiveFormsModule,
    TranslateDirective,
    OI_FORM_VALIDATION_DIRECTIVES,
    SaveButtonComponent,
    SelectOrCreateComponent,
    ServerIdentityComponent,
    OIBusObjectFormControlComponent
  ]
})
export class RegisterOibusModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly oibusService = inject(EngineService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly notificationService = inject(NotificationService);
  private readonly certificateService = inject(CertificateService);
  /** Imports a certificate trusted to validate the certificate of OIAnalytics */
  readonly trustedCertificateCreator = inject(CertificateCreator).creatorFor({ purpose: 'trust' }, isTrustedCertificate);
  readonly certificateValidations = SERVER_CERTIFICATE_VALIDATIONS;
  readonly proxySettingsAttribute = REGISTRATION_PROXY_SETTINGS;
  // the certificates of the store, the proxy offering the ones it can select (see `OibusCertificateFormControlComponent`)
  readonly certificates = toSignal(this.certificateService.list(), { initialValue: [] });
  // the certificate of OIAnalytics is validated against a certificate OIBus trusts, which has no private key
  readonly trustedCertificates = computed(() => this.certificates().filter(isTrustedCertificate));
  readonly state = new ObservableState();
  readonly testState = new ObservableState();
  readonly testLoading = signal(false);
  readonly testSuccess = signal(false);
  readonly testError = signal<string | null>(null);
  /** The identity OIAnalytics presented at the last test when its certificate does not validate, to review and trust */
  readonly testServerIdentity = signal<PresentedServerIdentity | null>(null);
  /**
   * The identity of OIAnalytics trusted in the form, not saved yet: the tests trust it, and saving the registration adds its
   * certificate to the store and selects it. Dropped when the settings connect to another server.
   */
  readonly trustedIdentity = signal<ServerIdentity | null>(null);
  private trustedEndpoint: string | null = null;
  /** The server the last connection test connected to: the identity it presented is only reviewed for this server */
  private testedEndpoint: string | null = null;
  readonly ignoreRemoteUpdate = signal(false);
  /** The permissions whose commands are only partly allowed: shown revoked, saving applies them to all their commands */
  readonly partialPermissions = signal<ReadonlyArray<CommandPermission>>([]);

  readonly form = this.fb.group({
    host: ['', Validators.required],
    // the proxy, as the connectors show it (see `REGISTRATION_PROXY_SETTINGS`)
    proxySettings: this.fb.group({ proxy: createProxyGroup(this.fb) }),
    useApiGateway: [false as boolean, Validators.required],
    apiGatewayHeaderKey: '',
    apiGatewayHeaderValue: '',
    apiGatewayBaseEndpoint: '',
    certificateValidation: ['standard' as ServerCertificateValidation, Validators.required],
    trustedCertificateId: [{ value: null as string | null, disabled: true }, Validators.required],
    commandRefreshInterval: [60, [Validators.required, Validators.min(1), Validators.max(3600)]],
    commandRetryInterval: [5, [Validators.required, Validators.min(1), Validators.max(3600)]],
    messageRetryInterval: [5, [Validators.required, Validators.min(1), Validators.max(3600)]],
    commandPermissions: this.fb.group({
      updateVersion: [true, Validators.required],
      operate: [true, Validators.required],
      configureEngine: [true, Validators.required],
      configureDataFlow: [true, Validators.required],
      manageCertificates: [true, Validators.required],
      configureCustomCode: [false, Validators.required],
      manageAccess: [true, Validators.required],
      manageRegistration: [true, Validators.required],
      connectToDataSources: [true, Validators.required],
      manageCache: [true, Validators.required],
      diagnostics: [false, Validators.required],
      setpoint: [false, Validators.required]
    })
  });
  private mode: 'register' | 'edit' = 'register';
  private host = '';
  // the permissions are changed by code (prepare, enable/disable all), outside of the template events
  // patched by prepare(), possibly after the first rendering
  readonly useApiGateway = trackControl(() => this.form.controls.useApiGateway);
  readonly certificateValidation = toSignal(this.form.controls.certificateValidation.valueChanges, {
    initialValue: this.form.controls.certificateValidation.value
  });
  // the host is disabled in edition: its raw value is tracked
  private readonly host$ = this.form.controls.host.valueChanges.pipe(map(() => this.form.controls.host.getRawValue()));
  /** Whether OIBus reaches OIAnalytics with TLS: its certificate is only validated then (not with an `http://` host) */
  readonly usesTls = toSignal(this.host$.pipe(map(host => usesTls(host))), { initialValue: false });
  /** Whether OIBus would talk to OIAnalytics in clear, on an `http://` host: only a warning, the network may be trusted */
  readonly clearText = toSignal(this.host$.pipe(map(host => isClearTextUrl(host))), { initialValue: false });

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.trustedIdentity() && this.endpoint() !== this.trustedEndpoint) {
        this.trustedIdentity.set(null);
      }
      if (this.testServerIdentity() && this.endpoint() !== this.testedEndpoint) {
        this.testServerIdentity.set(null);
      }
    });
    // the validation of the certificate of OIAnalytics only applies with TLS, and the trusted certificate is only selected,
    // and required, with the trusted validation
    merge(this.host$, this.form.controls.certificateValidation.valueChanges)
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        const { certificateValidation, trustedCertificateId } = this.form.controls;
        if (usesTls(this.form.controls.host.getRawValue())) {
          certificateValidation.enable({ emitEvent: false });
        } else {
          certificateValidation.disable({ emitEvent: false });
        }
        if (certificateValidation.enabled && certificateValidation.value === 'trusted') {
          trustedCertificateId.enable({ emitEvent: false });
        } else {
          trustedCertificateId.disable({ emitEvent: false });
        }
      });
  }
  private readonly commandPermissions = trackControl(() => this.form.controls.commandPermissions);
  // the checkbox of a group shows whether all, none or only some of its permissions are allowed (locked permissions ignored)
  readonly permissionGroups = computed(() => {
    const controls = this.commandPermissions()!.controls;
    return COMMAND_PERMISSION_GROUPS.map(group => {
      const values = group.permissions.filter(permission => controls[permission].enabled).map(permission => controls[permission].value);
      return {
        ...group,
        allAllowed: values.length > 0 && values.every(value => value),
        noneAllowed: values.every(value => !value),
        locked: values.length === 0
      };
    });
  });

  /**
   * Prepares the component for edition.
   */
  prepare(registration: RegistrationSettingsDTO, mode: 'edit' | 'register', ignoreRemoteUpdate: boolean) {
    this.mode = mode;
    this.form.patchValue({
      host: registration.host,
      // the password is not sent: left empty, the saved one is kept
      proxySettings: { proxy: { ...registration.proxy, password: null } },
      useApiGateway: registration.useApiGateway,
      apiGatewayHeaderKey: registration.apiGatewayHeaderKey || '',
      apiGatewayHeaderValue: '',
      apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint || '',
      certificateValidation: registration.certificateValidation,
      trustedCertificateId: registration.trustedCertificateId,
      commandRefreshInterval: registration.commandRefreshInterval,
      commandRetryInterval: registration.commandRetryInterval,
      messageRetryInterval: registration.messageRetryInterval,
      commandPermissions: registration.commandPermissions
    });
    this.partialPermissions.set(registration.partialCommandPermissions);
    if (this.mode === 'edit') {
      this.host = registration.host;
      this.form.controls.host.disable();
    }
    if (ignoreRemoteUpdate) {
      this.ignoreRemoteUpdate.set(true);
      this.form.controls.commandPermissions.controls.updateVersion.setValue(false);
      this.form.controls.commandPermissions.controls.updateVersion.disable();
    }
  }

  cancel() {
    this.modal.dismiss();
  }

  testConnection() {
    if (!this.form.valid) {
      return;
    }

    const command = this.buildCommand();

    // Reset test state
    this.testLoading.set(true);
    this.testSuccess.set(false);
    this.testError.set(null);
    this.testServerIdentity.set(null);
    this.testedEndpoint = this.endpoint();

    this.oibusService
      .testOIAnalyticsConnection(command)
      .pipe(this.testState.pendingUntilFinalization())
      .subscribe({
        next: result => {
          this.testLoading.set(false);
          if (result.serverIdentity && result.serverIdentity.status !== 'trusted') {
            // the connection was not tested further: the user reviews the identity of OIAnalytics first
            this.testServerIdentity.set(result.serverIdentity);
            return;
          }
          this.testSuccess.set(true);
          this.notificationService.success('oia-module.registration.test-connection-success');
        },
        error: (httpError: HttpErrorResponse) => {
          this.testError.set(extractErrorMessage(httpError));
          this.testLoading.set(false);
        }
      });
  }

  /** Trusts the identity OIAnalytics presented in the form (saved with the registration), and tests the connection again */
  trustServerIdentity(identity: ServerIdentity) {
    this.trustedIdentity.set(identity);
    this.trustedEndpoint = this.endpoint();
    this.testConnection();
  }

  /** The server the settings connect to, and how its certificate is validated (see serverEndpointOf) */
  private endpoint(): string {
    const { host, certificateValidation, trustedCertificateId } = this.form.getRawValue();
    return serverEndpointOf({ host: this.mode === 'edit' ? this.host : host, certificateValidation, trustedCertificateId });
  }

  save() {
    if (!this.form.valid) {
      return;
    }

    const command = this.buildCommand();
    if (this.mode === 'register') {
      this.oibusService
        .register(command)
        .pipe(this.state.pendingUntilFinalization())
        .subscribe(() => {
          this.modal.close();
        });
    } else {
      this.oibusService
        .editRegistrationSettings(command)
        .pipe(this.state.pendingUntilFinalization())
        .subscribe(() => {
          this.modal.close();
        });
    }
  }

  private buildCommand(): RegistrationSettingsCommandDTO {
    const formValue = this.form.getRawValue();
    // without TLS, no certificate is validated
    const certificateValidation = this.form.controls.certificateValidation.enabled ? formValue.certificateValidation : 'standard';
    return {
      host: this.mode === 'edit' ? this.host : formValue.host,
      certificateValidation,
      trustedCertificateId: certificateValidation === 'trusted' ? formValue.trustedCertificateId : null,
      // the settings of the proxy that do not apply are disabled, left out
      proxy: this.form.controls.proxySettings.controls.proxy.value as ProxySettings,
      useApiGateway: formValue.useApiGateway,
      apiGatewayHeaderKey: formValue.apiGatewayHeaderKey,
      apiGatewayHeaderValue: formValue.apiGatewayHeaderValue,
      apiGatewayBaseEndpoint: formValue.apiGatewayBaseEndpoint,
      commandRefreshInterval: formValue.commandRefreshInterval,
      commandRetryInterval: formValue.commandRetryInterval,
      messageRetryInterval: formValue.messageRetryInterval,
      commandPermissions: { ...formValue.commandPermissions },
      ...(this.trustedIdentity() ? { serverTrust: { identity: this.trustedIdentity()! } } : {})
    };
  }

  setGroupPermissions(group: CommandPermissionGroup, value: boolean) {
    const controls = this.form.controls.commandPermissions.controls;
    for (const permission of group.permissions) {
      // the permissions locked by the OIBus startup arguments are disabled
      if (controls[permission].enabled) {
        controls[permission].setValue(value);
      }
    }
  }
}
