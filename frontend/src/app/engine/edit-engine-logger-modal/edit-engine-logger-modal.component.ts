import { ChangeDetectionStrategy, Component, inject, Signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, ValidatorFn, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { isClearTextUrl } from '@oibus/shared/domain/engine.model';
import { DEFAULT_LOG_RETENTION, LOG_LEVELS, LogLevel, LogRetention } from '@oibus/shared/domain/logs.model';

import { EngineService } from '../../services/engine.service';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { isLogRetentionUsed, LOG_RETENTIONS } from '../../shared/log-retention';
import { NotificationService } from '../../shared/notification.service';

type LoggerOutput = 'console' | 'file' | 'database' | 'loki' | 'oia' | 'syslog';
/** The outputs that have settings besides their level */
const LEVEL_DEPENDENT_OUTPUTS = ['oia', 'file', 'loki'] as const;
type LevelDependentOutput = (typeof LEVEL_DEPENDENT_OUTPUTS)[number];
const LOG_RETENTION_VALIDATORS = [Validators.required, Validators.min(1), Validators.max(3650)];

@Component({
  selector: 'oi-edit-engine-logger-modal',
  templateUrl: './edit-engine-logger-modal.component.html',
  styleUrl: './edit-engine-logger-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TranslateDirective, ReactiveFormsModule, OI_FORM_VALIDATION_DIRECTIVES]
})
export class EditEngineLoggerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly engineService = inject(EngineService);
  private readonly notificationService = inject(NotificationService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly logLevels = LOG_LEVELS;
  readonly logRetentions = LOG_RETENTIONS;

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
        port: [514 as number | null, [Validators.required, Validators.min(1), Validators.max(65535)]],
        protocol: ['udp4' as 'udp4' | 'tcp', Validators.required]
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
    this.form.patchValue({
      auditRetentionDuration: settings.auditRetentionDuration ?? 0,
      metricsRetentionDuration: settings.metricsRetentionDuration ?? 0,
      logParameters: settings.logger
    });
    for (const output of LEVEL_DEPENDENT_OUTPUTS) {
      this.applyLevel(output, this.form.controls.logParameters.controls[output].controls.level.value);
    }
    this.applyLogRetentionLevel(this.form.controls.logParameters.controls.database.controls.level.value);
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
  }

  save() {
    if (!this.form.valid) {
      return;
    }
    const formValue = this.form.getRawValue();
    this.engineService
      .updateEngineLogger({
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
          level: formValue.logParameters.loki.level,
          interval: formValue.logParameters.loki.interval!,
          address: formValue.logParameters.loki.address,
          username: formValue.logParameters.loki.username ?? '',
          password: formValue.logParameters.loki.password ?? ''
        },
        oia: {
          level: formValue.logParameters.oia.level,
          interval: formValue.logParameters.oia.interval!
        },
        syslog: {
          level: formValue.logParameters.syslog.level,
          host: formValue.logParameters.syslog.host,
          port: formValue.logParameters.syslog.port!,
          protocol: formValue.logParameters.syslog.protocol
        }
      })
      .subscribe(() => {
        this.notificationService.success('engine.updated');
        this.modal.close();
      });
  }

  cancel() {
    this.modal.dismiss();
  }
}
