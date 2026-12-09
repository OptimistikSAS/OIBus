import { inject, Pipe, PipeTransform } from '@angular/core';

import { TranslateService } from '@ngx-translate/core';

import { UserInfo } from '@oibus/shared/common/types';

// Non-real users recording changes, whose display name must be translated
const TRANSLATED_USER_IDS = ['oianalytics', 'system'];

/**
 * Displays the user who performed an audited change: its friendly name, or a translated label for
 * the OIAnalytics and system users, and the API token they made it with, if any.
 */
@Pipe({
  name: 'auditUser',
  pure: false
})
export class AuditUserPipe implements PipeTransform {
  private readonly translateService = inject(TranslateService);

  transform(user: UserInfo | null | undefined, apiTokenName: string | null = null): string {
    if (!user) {
      return '';
    }
    const name = TRANSLATED_USER_IDS.includes(user.id)
      ? this.translateService.instant(`audit.users.${user.id}`)
      : user.friendlyName || user.id;
    return apiTokenName ? this.translateService.instant('audit.users.with-api-token', { user: name, token: apiTokenName }) : name;
  }
}
