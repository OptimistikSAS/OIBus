import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal, NgbTypeahead } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom, Observable, of, switchMap, tap, timer } from 'rxjs';

import { UserCommandDTO } from '@oibus/shared/api/user.model';
import { Language, LANGUAGES, Theme, THEMES, Timezone } from '@oibus/shared/common/types';
import { UserDTO } from '@oibus/shared/internal/user.model';

import { UserSettingsService } from '../../services/user-settings.service';
import { CurrentUserService } from '../../shared/current-user.service';
import { DismissibleEditor } from '../../shared/editor-modal';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../shared/form/form-validation-directives';
import { inMemoryTypeahead } from '../../shared/form/typeahead';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { ObservableState, SaveButtonComponent } from '../../shared/save-button/save-button.component';
import { ThemeService } from '../../shared/theme.service';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { WindowService } from '../../shared/window.service';
import { ChangePasswordModalComponent } from '../change-password-modal/change-password-modal.component';

// TypeScript issue with Intl: https://github.com/microsoft/TypeScript/issues/49231
// eslint-disable-next-line @typescript-eslint/no-namespace
declare namespace Intl {
  type Key = 'calendar' | 'collation' | 'currency' | 'numberingSystem' | 'timeZone' | 'unit';

  function supportedValuesOf(input: Key): Array<string>;
}

@Component({
  selector: 'oi-edit-user-settings',
  templateUrl: './edit-user-settings.component.html',
  styleUrl: './edit-user-settings.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, NgbTypeahead, SaveButtonComponent, ReactiveFormsModule, OI_FORM_VALIDATION_DIRECTIVES]
})
/** The settings of the current user, edited in a modal opened from the account menu */
export class EditUserSettingsComponent implements DismissibleEditor {
  private activeModal = inject(NgbActiveModal);
  private modalService = inject(ModalService);
  private userSettingsService = inject(UserSettingsService);
  private notificationService = inject(NotificationService);
  private translateService = inject(TranslateService);
  private windowService = inject(WindowService);
  private currentUserService = inject(CurrentUserService);
  private themeService = inject(ThemeService);
  private unsavedChangesConfirmation = inject(UnsavedChangesConfirmationService);

  readonly form = inject(NonNullableFormBuilder).group({
    firstName: [null as string | null, [Validators.maxLength(50)]],
    lastName: [null as string | null, [Validators.maxLength(50)]],
    timezone: ['' as Timezone, Validators.required],
    language: ['' as Language, Validators.required],
    theme: ['light' as Theme, Validators.required]
  });
  readonly editedUserSettings = signal<UserDTO | null>(null);

  readonly state = new ObservableState();

  readonly languages: ReadonlyArray<Language> = LANGUAGES;
  readonly themes: ReadonlyArray<Theme> = THEMES;

  private static readonly LANGUAGE_DISPLAY_NAMES: Record<Language, string> = {
    en: 'English',
    fr: 'Français',
    zh: '中文'
  };

  private readonly timezones: ReadonlyArray<Timezone> = Intl.supportedValuesOf('timeZone');
  readonly timezoneTypeahead: (text$: Observable<string>) => Observable<Array<Timezone>> = inMemoryTypeahead(
    () => ['UTC', ...this.timezones],
    timezone => timezone
  );

  constructor() {
    this.loadSettingsAndPopulate().subscribe();
  }

  canDismiss(): boolean | Promise<boolean> {
    if (this.form.dirty) {
      return firstValueFrom(this.unsavedChangesConfirmation.confirmUnsavedChanges(), { defaultValue: false });
    }
    return true;
  }

  cancel() {
    this.activeModal.dismiss();
  }

  save() {
    if (!this.form.valid) {
      return;
    }

    const formValue = this.form.value;
    const command: UserCommandDTO = {
      email: this.editedUserSettings()!.email,
      login: this.editedUserSettings()!.login,
      firstName: formValue.firstName!,
      lastName: formValue.lastName!,
      language: formValue.language!,
      timezone: formValue.timezone!,
      theme: formValue.theme!
    };

    this.userSettingsService
      .update(this.editedUserSettings()!.id, command)
      .pipe(
        this.state.pendingUntilFinalization(),
        tap(() => {
          this.notificationService.success('user-settings.edit-user-settings.saved');
          this.form.markAsPristine();
        }),
        switchMap(() => this.loadSettingsAndPopulate()),
        // the theme applies at once, and is kept if the application reloads
        tap(settings => this.themeService.use(settings.theme)),
        switchMap(settings => {
          if (settings.language === this.translateService.getCurrentLang() && settings.timezone === this.currentUserService.getTimezone()) {
            this.activeModal.close(settings);
            return of(settings);
          } else {
            // the application is reloaded in the language and the timezone chosen
            return timer(500).pipe(
              tap(() => {
                this.windowService.storeLanguage(settings.language);
                this.windowService.storeTimezone(settings.timezone);
                this.windowService.reload();
              })
            );
          }
        })
      )
      .subscribe();
  }

  private loadSettingsAndPopulate(): Observable<UserDTO> {
    return this.userSettingsService.currentUser().pipe(
      tap(settings => {
        this.editedUserSettings.set(settings);
        const formValue = {
          firstName: settings.firstName,
          lastName: settings.lastName,
          timezone: settings.timezone,
          language: settings.language,
          theme: settings.theme
        };
        this.form.setValue(formValue);
      })
    );
  }

  openChangePasswordModal() {
    this.modalService.open(ChangePasswordModalComponent, { size: 'sm', backdrop: 'static' });
  }

  languageDisplayName(lang: Language): string {
    return EditUserSettingsComponent.LANGUAGE_DISPLAY_NAMES[lang];
  }
}
