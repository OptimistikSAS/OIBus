import { inject, LOCALE_ID } from '@angular/core';

import { TranslateService } from '@ngx-translate/core';

import { AuditLogDTO } from '@oibus/shared/internal/audit.model';

import { MetricsTimeRange } from '../../services/metrics-history.service';
import { CurrentUserService } from '../current-user.service';
import { formatDateTime } from '../datetime.pipe';
import { ChartMarker } from './chart';

// Non-real users recording changes, whose display name is translated (see AuditUserPipe)
const TRANSLATED_USER_IDS = ['oianalytics', 'system'];

/**
 * Returns a function turning the configuration changes of the audit trail into chart markers, those of a time range.
 * To call in an injection context.
 */
export function injectAuditMarkers(): (entries: Array<AuditLogDTO>, range: MetricsTimeRange) => Array<ChartMarker> {
  const translate = inject(TranslateService);
  const locale = inject(LOCALE_ID);
  const timezone = inject(CurrentUserService).getTimezone();
  return (entries, range) => {
    const start = Date.parse(range.start);
    const end = Date.parse(range.end);
    return entries
      .map(entry => ({ entry, time: Date.parse(entry.createdAt) }))
      .filter(({ time }) => time >= start && time < end)
      .map(({ entry, time }) => ({
        time,
        label: translate.instant('chart.marker', {
          action: translate.instant(`audit.actions.${entry.action}`),
          entityType: translate.instant(`enums.audit-entity-types.${entry.entityType}`),
          name: entry.entity.name || entry.entityId,
          user: TRANSLATED_USER_IDS.includes(entry.user.id)
            ? translate.instant(`audit.users.${entry.user.id}`)
            : entry.user.friendlyName || entry.user.id,
          date: formatDateTime(entry.createdAt, locale, timezone, 'short')
        })
      }));
  };
}
