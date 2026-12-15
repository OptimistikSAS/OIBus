import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { DateTime } from 'luxon';

import { Instant } from '@oibus/shared/common/types';
import { API_TOKEN_NAME_MAX_LENGTH, API_TOKEN_SCOPES, ApiTokenScope } from '@oibus/shared/domain/api-token.model';
import { ApiTokenCommandDTO, CreatedApiTokenDTO } from '@oibus/shared/internal/api-token.model';

import { ApiTokenService } from '../../services/api-token.service';
import { ClipboardCopyDirective } from '../../shared/clipboard-copy-directive';
import { DatetimepickerComponent } from '../../shared/datetimepicker/datetimepicker.component';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { NotificationService } from '../../shared/notification.service';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';

/** How long a new token lasts: a number of days, until a chosen date, or forever */
export const API_TOKEN_EXPIRIES = ['30', '90', '365', 'custom', 'never'] as const;
export type ApiTokenExpiry = (typeof API_TOKEN_EXPIRIES)[number];

/** The scopes are grouped by their action: `read:config` is a read scope */
const SCOPE_ACTIONS = ['read', 'operate', 'write', 'push'] as const;

/** The scopes the usual tokens need, ticked in one click */
export const API_TOKEN_PRESETS = {
  'read-only': ['read:config', 'read:metrics', 'read:data', 'read:logs'],
  monitoring: ['read:config', 'read:metrics', 'read:logs', 'operate:oibus'],
  'full-configuration': API_TOKEN_SCOPES.filter(scope => !scope.startsWith('push:')),
  'push-content': ['push:content']
} satisfies Record<string, ReadonlyArray<ApiTokenScope>>;
export type ApiTokenPreset = keyof typeof API_TOKEN_PRESETS;

/** The scopes ticked, one control a scope */
const scopeValues = (scopes: ReadonlyArray<ApiTokenScope>) =>
  Object.fromEntries(API_TOKEN_SCOPES.map(scope => [scope, scopes.includes(scope)])) as Record<ApiTokenScope, boolean>;

/** A token holds at least one scope */
const atLeastOneScope = (group: AbstractControl): ValidationErrors | null =>
  Object.values(group.value as Record<ApiTokenScope, boolean>).some(Boolean) ? null : { noScope: true };

/** A chosen expiry date is in the future */
const inTheFuture = (control: AbstractControl<Instant | null>): ValidationErrors | null =>
  control.value && DateTime.fromISO(control.value) <= DateTime.now() ? { expiryInThePast: true } : null;

/**
 * Creates an API token for the current user, then shows its secret: the only time it is given. Closed with the token
 * created, dismissed when no token was created.
 */
@Component({
  selector: 'oi-create-api-token-modal',
  templateUrl: './create-api-token-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateDirective,
    TranslatePipe,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    DatetimepickerComponent,
    SaveButtonComponent,
    ClipboardCopyDirective
  ]
})
export class CreateApiTokenModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly apiTokenService = inject(ApiTokenService);
  private readonly notificationService = inject(NotificationService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly scopeGroups = SCOPE_ACTIONS.map(action => ({
    action,
    scopes: API_TOKEN_SCOPES.filter(scope => scope.startsWith(`${action}:`))
  }));
  readonly presets = Object.keys(API_TOKEN_PRESETS) as Array<ApiTokenPreset>;
  readonly expiries = API_TOKEN_EXPIRIES;
  readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(API_TOKEN_NAME_MAX_LENGTH)]],
    scopes: this.fb.group(scopeValues(['read:config']), { validators: atLeastOneScope }),
    expiry: ['90' as ApiTokenExpiry],
    customExpiry: this.fb.control<Instant | null>({ value: null, disabled: true }, [Validators.required, inTheFuture])
  });
  readonly state = new ObservableState();
  /** The token created, with its secret, shown once created */
  readonly created = signal<CreatedApiTokenDTO | null>(null);

  constructor() {
    this.form.controls.expiry.valueChanges.pipe(takeUntilDestroyed()).subscribe(expiry => {
      if (expiry === 'custom') {
        this.form.controls.customExpiry.enable();
      } else {
        this.form.controls.customExpiry.disable();
      }
    });
  }

  /** Ticks the scopes of a preset, and only them */
  applyPreset(preset: ApiTokenPreset) {
    this.form.controls.scopes.setValue(scopeValues(API_TOKEN_PRESETS[preset]));
    this.form.controls.scopes.markAsDirty();
  }

  create() {
    if (!this.form.valid) {
      return;
    }
    const value = this.form.getRawValue();
    const command: ApiTokenCommandDTO = {
      name: value.name.trim(),
      scopes: API_TOKEN_SCOPES.filter(scope => value.scopes[scope]),
      expiresAt: this.toExpiresAt(value.expiry, value.customExpiry)
    };
    this.apiTokenService
      .create(command)
      .pipe(this.state.pendingUntilFinalization())
      .subscribe(created => this.created.set(created));
  }

  copied() {
    this.notificationService.success('user-settings.api-tokens.secret-copied');
  }

  /** Closes the modal with the token created, once its secret is copied */
  done() {
    this.modal.close(this.created()!.token);
  }

  cancel() {
    this.modal.dismiss();
  }

  private toExpiresAt(expiry: ApiTokenExpiry, customExpiry: Instant | null): Instant | null {
    switch (expiry) {
      case 'never':
        return null;
      case 'custom':
        return customExpiry;
      default:
        return DateTime.now()
          .plus({ days: Number(expiry) })
          .toUTC()
          .toISO()!;
    }
  }
}
