import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, ValidatorFn, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, merge } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { EngineLoggerCommandDTO, EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { isClearTextUrl, SyslogProtocol, usesTls } from '@oibus/shared/domain/engine.model';
import { DEFAULT_LOG_RETENTION, LOG_LEVELS, LogLevel, LogRetention } from '@oibus/shared/domain/logs.model';
import { SERVER_CERTIFICATE_VALIDATIONS, ServerCertificateValidation, ServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { CertificateCreator } from '../../certificates/certificate-creator.service';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { SelectOrCreateComponent } from '../../shared/form/select-or-create/select-or-create.component';
import { isLogRetentionUsed, LOG_RETENTIONS } from '../../shared/log-retention';
import { NotificationService } from '../../shared/notification.service';
import { SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { ServerIdentityComponent } from '../../shared/server-trust/server-identity/server-identity.component';
import { LogExportTest } from './log-export-test';

type LoggerOutput = 'console' | 'file' | 'database' | 'loki' | 'oia' | 'syslog';
/** The outputs that have settings besides their level */
const LEVEL_DEPENDENT_OUTPUTS = ['oia', 'file', 'loki', 'syslog'] as const;
type LevelDependentOutput = (typeof LEVEL_DEPENDENT_OUTPUTS)[number];
const LOG_RETENTION_VALIDATORS = [Validators.required, Validators.min(1), Validators.max(3650)];

/** The ports of syslog: over UDP or TCP, and over TLS (RFC 5425) */
const SYSLOG_PORT = 514;
const SYSLOG_TLS_PORT = 6514;

/**
 * Whether the certificate of the Loki or syslog server can be validated against a certificate: an active X.509 certificate
 * trusted
 */
function isTrustedCertificate(certificate: CertificateDTO): boolean {
  return certificate.status === 'active' && certificate.format === 'x509' && certificate.purposes.includes('trust');
}

/** Whether OIBus can present a certificate to a syslog server requiring one: an active X.509 key pair authenticating a client */
function isClientCertificate(certificate: CertificateDTO): boolean {
  return (
    certificate.status === 'active' &&
    certificate.format === 'x509' &&
    certificate.kind === 'key-pair' &&
    certificate.purposes.includes('client-authentication')
  );
}

@Component({
  selector: 'oi-edit-engine-logger-modal',
  templateUrl: './edit-engine-logger-modal.component.html',
  styleUrl: './edit-engine-logger-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslatePipe,
    TranslateDirective,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    SelectOrCreateComponent,
    SaveButtonComponent,
    ServerIdentityComponent
  ]
})
export class EditEngineLoggerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly notificationService = inject(NotificationService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly certificateService = inject(CertificateService);
  private readonly certificateCreator = inject(CertificateCreator);
  /** Imports a certificate trusted to validate the certificate of the Loki or syslog server */
  readonly trustedCertificateCreator = this.certificateCreator.creatorFor({ purpose: 'trust' }, isTrustedCertificate);
  /** Creates or imports the certificate OIBus presents to a syslog server requiring one */
  readonly clientCertificateCreator = this.certificateCreator.creatorFor({ purpose: 'client-authentication' }, isClientCertificate);

  readonly logLevels = LOG_LEVELS;
  readonly logRetentions = LOG_RETENTIONS;
  readonly certificateValidations = SERVER_CERTIFICATE_VALIDATIONS;
  private readonly certificates = toSignal(this.certificateService.list(), { initialValue: [] });
  // the certificate of the Loki or syslog server is validated against a certificate OIBus trusts, which has no private key
  readonly trustedCertificates = computed(() => this.certificates().filter(isTrustedCertificate));
  readonly clientCertificates = computed(() => this.certificates().filter(isClientCertificate));

  readonly form = this.fb.group({
    auditRetentionDuration: [0 as number | null, [Validators.required, Validators.min(0)]],
    metricsRetentionDuration: [0 as number | null, [Validators.required, Validators.min(0)]],
    logParameters: this.fb.group({
      console: this.fb.group({
        level: ['silent' as LogLevel, Validators.required]
      }),
      file: this.fb.group({
        level: ['info' as LogLevel, Validators.required],
        maxFileSize: [null as number | null, [Validators.required, Validators.min(1), Validators.max(50)]],
        numberOfFiles: [null as number | null, [Validators.required, Validators.min(1)]]
      }),
      database: this.fb.group({
        level: ['info' as LogLevel, Validators.required],
        retention: this.fb.group({
          error: [DEFAULT_LOG_RETENTION.error as number | null, LOG_RETENTION_VALIDATORS],
          info: [DEFAULT_LOG_RETENTION.info as number | null, LOG_RETENTION_VALIDATORS],
          debug: [DEFAULT_LOG_RETENTION.debug as number | null, LOG_RETENTION_VALIDATORS],
          trace: [DEFAULT_LOG_RETENTION.trace as number | null, LOG_RETENTION_VALIDATORS]
        })
      }),
      loki: this.fb.group({
        level: ['silent' as LogLevel, Validators.required],
        interval: [null as number | null, [Validators.required, Validators.min(10)]],
        address: ['', Validators.pattern(/http.*/)],
        // the validation of the certificate of an https:// Loki server
        certificateValidation: ['standard' as ServerCertificateValidation, Validators.required],
        trustedCertificateId: [{ value: null as string | null, disabled: true }, Validators.required],
        username: null as string | null,
        password: null as string | null
      }),
      oia: this.fb.group({
        level: ['silent' as LogLevel, Validators.required],
        interval: [null as number | null, [Validators.required, Validators.min(10)]]
      }),
      syslog: this.fb.group({
        level: ['silent' as LogLevel, Validators.required],
        host: ['' as string],
        port: [SYSLOG_PORT as number | null, [Validators.required, Validators.min(1), Validators.max(65535)]],
        protocol: ['udp4' as SyslogProtocol, Validators.required],
        // the validation of the certificate of a syslog server reached over TLS, and the certificate presented to it
        certificateValidation: ['standard' as ServerCertificateValidation, Validators.required],
        trustedCertificateId: [{ value: null as string | null, disabled: true }, Validators.required],
        clientCertificateId: [null as string | null]
      })
    })
  });

  /** Level of each logging output, as signals for the template (the form is also patched by `initialize()`) */
  private readonly levels: Record<LoggerOutput, Signal<LogLevel>> = {
    console: this.levelSignal('console'),
    file: this.levelSignal('file'),
    database: this.levelSignal('database'),
    loki: this.levelSignal('loki'),
    oia: this.levelSignal('oia'),
    syslog: this.levelSignal('syslog')
  };

  /**
   * Whether the logs would be exported to Loki with credentials (a username or a password) without TLS, on an `http://`
   * address: only a warning, Loki may be reached on a trusted network
   */
  readonly lokiSendsCredentialsInClear = toSignal(
    this.form.controls.logParameters.controls.loki.valueChanges.pipe(
      map(() => {
        const loki = this.form.controls.logParameters.controls.loki.getRawValue();
        return isClearTextUrl(loki.address) && (!!loki.username || !!loki.password);
      })
    ),
    { initialValue: false }
  );

  /** Whether OIBus reaches Loki with TLS: the certificate of the Loki server is only validated then (not with an `http://` URL) */
  readonly lokiUsesTls = toSignal(this.form.controls.logParameters.controls.loki.controls.address.valueChanges.pipe(map(usesTls)), {
    initialValue: false
  });
  readonly lokiCertificateValidation = toSignal(
    this.form.controls.logParameters.controls.loki.controls.certificateValidation.valueChanges,
    {
      initialValue: this.form.controls.logParameters.controls.loki.controls.certificateValidation.value
    }
  );

  /** Whether the form is being filled with the saved settings */
  private initializing = false;

  /** The test of the export to Loki, and the identity of the Loki server reviewed and trusted in the form */
  readonly lokiTest = new LogExportTest(() => this.lokiEndpoint());

  /** The protocol of the export to syslog: the certificate of the syslog server is only validated over TLS */
  readonly syslogProtocol = toSignal(this.form.controls.logParameters.controls.syslog.controls.protocol.valueChanges, {
    initialValue: this.form.controls.logParameters.controls.syslog.controls.protocol.value
  });
  readonly syslogCertificateValidation = toSignal(
    this.form.controls.logParameters.controls.syslog.controls.certificateValidation.valueChanges,
    {
      initialValue: this.form.controls.logParameters.controls.syslog.controls.certificateValidation.value
    }
  );
  /** The test of the export to syslog, and the identity of the syslog server reviewed and trusted in the form */
  readonly syslogTest = new LogExportTest(() => this.syslogEndpoint());

  /** Settings only used (and validated) when the level of their output is not silent */
  private readonly levelDependentControls: Record<
    LevelDependentOutput,
    Array<{ control: AbstractControl; validators: Array<ValidatorFn> }>
  > = {
    oia: [
      { control: this.form.controls.logParameters.controls.oia.controls.interval, validators: [Validators.required, Validators.min(10)] }
    ],
    file: [
      {
        control: this.form.controls.logParameters.controls.file.controls.maxFileSize,
        validators: [Validators.required, Validators.min(1), Validators.max(50)]
      },
      {
        control: this.form.controls.logParameters.controls.file.controls.numberOfFiles,
        validators: [Validators.required, Validators.min(1)]
      }
    ],
    loki: [
      { control: this.form.controls.logParameters.controls.loki.controls.interval, validators: [Validators.required, Validators.min(10)] },
      { control: this.form.controls.logParameters.controls.loki.controls.address, validators: [Validators.pattern(/http.*/)] }
    ],
    syslog: [
      {
        control: this.form.controls.logParameters.controls.syslog.controls.port,
        validators: [Validators.required, Validators.min(1), Validators.max(65535)]
      }
    ]
  };

  constructor() {
    for (const output of LEVEL_DEPENDENT_OUTPUTS) {
      this.form.controls.logParameters.controls[output].controls.level.valueChanges
        .pipe(takeUntilDestroyed())
        .subscribe(level => this.applyLevel(output, level));
    }
    this.form.controls.logParameters.controls.database.controls.level.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(level => this.applyLogRetentionLevel(level));
    const loki = this.form.controls.logParameters.controls.loki.controls;
    merge(loki.address.valueChanges, loki.certificateValidation.valueChanges)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.applyLokiTls());
    this.form.controls.logParameters.controls.loki.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.lokiTest.settingsChanged());
    const syslog = this.form.controls.logParameters.controls.syslog.controls;
    syslog.protocol.valueChanges.pipe(takeUntilDestroyed()).subscribe(protocol => this.switchSyslogPort(protocol));
    merge(syslog.protocol.valueChanges, syslog.certificateValidation.valueChanges)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.applySyslogTls());
    this.form.controls.logParameters.controls.syslog.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.syslogTest.settingsChanged());
  }

  private levelSignal(output: LoggerOutput): Signal<LogLevel> {
    const levelControl = this.form.controls.logParameters.controls[output].controls.level;
    return toSignal(levelControl.valueChanges, { initialValue: levelControl.value });
  }

  isLevelSilent(output: LoggerOutput): boolean {
    return this.levels[output]() === 'silent';
  }

  /** Whether OIBus keeps logs the retention applies to at the selected level */
  isLogRetentionUsed(retention: keyof LogRetention): boolean {
    return isLogRetentionUsed(retention, this.levels.database());
  }

  initialize(settings: EngineSettingsDTO) {
    // the saved port is kept whatever the protocol: only a protocol changed in the form switches the usual port
    this.initializing = true;
    this.form.patchValue({
      auditRetentionDuration: settings.auditRetentionDuration ?? 0,
      metricsRetentionDuration: settings.metricsRetentionDuration ?? 0,
      logParameters: settings.logger
    });
    for (const output of LEVEL_DEPENDENT_OUTPUTS) {
      this.applyLevel(output, this.form.controls.logParameters.controls[output].controls.level.value);
    }
    this.applyLogRetentionLevel(this.form.controls.logParameters.controls.database.controls.level.value);
    this.initializing = false;
  }

  /**
   * Only validates the retention of the levels OIBus keeps logs of. The others keep their value, or get their default one
   * back when it is invalid, since the engine always validates them.
   */
  private applyLogRetentionLevel(level: LogLevel) {
    for (const retention of LOG_RETENTIONS) {
      const control = this.form.controls.logParameters.controls.database.controls.retention.controls[retention];
      if (isLogRetentionUsed(retention, level)) {
        control.setValidators(LOG_RETENTION_VALIDATORS);
        control.enable();
      } else {
        if (Validators.compose(LOG_RETENTION_VALIDATORS)!(control)) {
          control.setValue(DEFAULT_LOG_RETENTION[retention]);
        }
        control.clearValidators();
        control.disable();
      }
      control.updateValueAndValidity();
    }
  }

  /**
   * Disables (and stops validating) the settings of an output when its level is silent, enables them otherwise.
   */
  private applyLevel(output: LevelDependentOutput, level: LogLevel) {
    for (const { control, validators } of this.levelDependentControls[output]) {
      if (level === 'silent') {
        control.clearValidators();
        control.disable();
      } else {
        control.setValidators(validators);
        control.enable();
      }
      control.updateValueAndValidity();
    }
    if (output === 'loki') {
      this.applyLokiTls();
    }
    if (output === 'syslog') {
      this.applySyslogTls();
    }
  }

  /**
   * The validation of the certificate of the Loki server is only enabled (and validated) when the logs are exported to an
   * `https://` Loki server, its trusted certificate with the trusted validation. The values of the others are kept.
   */
  private applyLokiTls() {
    const loki = this.form.controls.logParameters.controls.loki.controls;
    const tls = loki.level.value !== 'silent' && usesTls(loki.address.value);
    const toggle = (control: AbstractControl, on: boolean) =>
      on ? control.enable({ emitEvent: false }) : control.disable({ emitEvent: false });
    toggle(loki.certificateValidation, tls);
    toggle(loki.trustedCertificateId, tls && loki.certificateValidation.value === 'trusted');
  }

  /**
   * The validation of the certificate of the syslog server, and the certificate presented to it, are only enabled (and
   * validated) when the logs are exported to syslog over TLS, its trusted certificate with the trusted validation. The values
   * of the others are kept.
   */
  private applySyslogTls() {
    const syslog = this.form.controls.logParameters.controls.syslog.controls;
    const tls = syslog.level.value !== 'silent' && syslog.protocol.value === 'tls';
    const toggle = (control: AbstractControl, on: boolean) =>
      on ? control.enable({ emitEvent: false }) : control.disable({ emitEvent: false });
    toggle(syslog.certificateValidation, tls);
    toggle(syslog.trustedCertificateId, tls && syslog.certificateValidation.value === 'trusted');
    toggle(syslog.clientCertificateId, tls);
  }

  /** Switches between the usual ports of syslog (514, 6514 over TLS) when the protocol changes, leaving another port as is */
  private switchSyslogPort(protocol: SyslogProtocol) {
    if (this.initializing) {
      return;
    }
    const port = this.form.controls.logParameters.controls.syslog.controls.port;
    if (protocol === 'tls' && port.value === SYSLOG_PORT) {
      port.setValue(SYSLOG_TLS_PORT);
    } else if (protocol !== 'tls' && port.value === SYSLOG_TLS_PORT) {
      port.setValue(SYSLOG_PORT);
    }
  }

  /** Tests the export to Loki, showing the identity of the Loki server when its certificate does not validate */
  testLoki() {
    const address = this.form.controls.logParameters.controls.loki.controls.address;
    if (address.invalid || !address.value) {
      address.markAsTouched();
      return;
    }
    this.lokiTest.run(this.engineService.testLoki(this.buildCommand()));
  }

  /** Trusts the identity the Loki server presented in the form (saved with the settings), and tests it again */
  trustLokiIdentity(identity: ServerIdentity) {
    this.lokiTest.trust(identity);
    this.testLoki();
  }

  /** Tests the export to syslog (over TCP or TLS), showing the identity of the syslog server when its certificate does not validate */
  testSyslog() {
    const { host, port } = this.form.controls.logParameters.controls.syslog.controls;
    if (!host.value || port.invalid) {
      host.markAsTouched();
      port.markAsTouched();
      return;
    }
    this.syslogTest.run(this.engineService.testSyslog(this.buildCommand()));
  }

  /** Trusts the identity the syslog server presented in the form (saved with the settings), and tests it again */
  trustSyslogIdentity(identity: ServerIdentity) {
    this.syslogTest.trust(identity);
    this.testSyslog();
  }

  /** The Loki server the settings export the logs to, and how its certificate is validated */
  private lokiEndpoint(): string {
    const { address, certificateValidation, trustedCertificateId } = this.form.controls.logParameters.controls.loki.getRawValue();
    return JSON.stringify([address, certificateValidation, trustedCertificateId]);
  }

  /** The syslog server the settings export the logs to, and how its certificate is validated */
  private syslogEndpoint(): string {
    const { host, port, protocol, certificateValidation, trustedCertificateId } =
      this.form.controls.logParameters.controls.syslog.getRawValue();
    return JSON.stringify([host, port, protocol, certificateValidation, trustedCertificateId]);
  }

  private buildCommand(): EngineLoggerCommandDTO {
    const formValue = this.form.getRawValue();
    const lokiControls = this.form.controls.logParameters.controls.loki.controls;
    const loki = formValue.logParameters.loki;
    // the validation of an http:// Loki server, or of one the logs are not exported to, is left out: the saved one is kept
    const certificateValidation = lokiControls.certificateValidation.enabled
      ? {
          certificateValidation: loki.certificateValidation,
          trustedCertificateId: loki.certificateValidation === 'trusted' ? loki.trustedCertificateId : null,
          ...(this.lokiTest.trustedIdentity() ? { serverTrust: { identity: this.lokiTest.trustedIdentity()! } } : {})
        }
      : {};
    const syslogControls = this.form.controls.logParameters.controls.syslog.controls;
    const syslog = formValue.logParameters.syslog;
    // the TLS settings of syslog over UDP or TCP, or not exported to, are left out: the saved ones are kept
    const syslogTls = syslogControls.certificateValidation.enabled
      ? {
          certificateValidation: syslog.certificateValidation,
          trustedCertificateId: syslog.certificateValidation === 'trusted' ? syslog.trustedCertificateId : null,
          ...(this.syslogTest.trustedIdentity() ? { serverTrust: { identity: this.syslogTest.trustedIdentity()! } } : {}),
          clientCertificateId: syslog.clientCertificateId || null
        }
      : {};
    return {
      auditRetentionDuration: formValue.auditRetentionDuration,
      metricsRetentionDuration: formValue.metricsRetentionDuration,
      console: { level: formValue.logParameters.console.level },
      file: {
        level: formValue.logParameters.file.level,
        maxFileSize: formValue.logParameters.file.maxFileSize!,
        numberOfFiles: formValue.logParameters.file.numberOfFiles!
      },
      database: {
        level: formValue.logParameters.database.level,
        retention: {
          error: formValue.logParameters.database.retention.error!,
          info: formValue.logParameters.database.retention.info!,
          debug: formValue.logParameters.database.retention.debug!,
          trace: formValue.logParameters.database.retention.trace!
        }
      },
      loki: {
        level: loki.level,
        interval: loki.interval!,
        address: loki.address,
        ...certificateValidation,
        username: loki.username ?? '',
        password: loki.password ?? ''
      },
      oia: {
        level: formValue.logParameters.oia.level,
        interval: formValue.logParameters.oia.interval!
      },
      syslog: {
        level: syslog.level,
        host: syslog.host,
        port: syslog.port!,
        protocol: syslog.protocol,
        ...syslogTls
      }
    };
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    this.engineService.updateEngineLogger(this.buildCommand()).subscribe(() => {
      this.notificationService.success('engine.updated');
      this.modal.close();
    });
  }

  cancel() {
    this.modal.dismiss();
  }
}
