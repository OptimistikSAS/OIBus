import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { TranslateDirective } from '@ngx-translate/core';
import { catchError, of } from 'rxjs';

import { SecurityWarningConnectorReferenceDTO, SecurityWarningDTO } from '@oibus/shared/internal/engine.model';

import { EngineService } from '../../services/engine.service';
import { DocsUrlService } from '../docs-url.service';
import { SECURITY_WARNING_DISPLAY } from '../security-warning-display';

/** What a warning is about, on the page of a connector: the connector, or a side of the history query */
function toSubjectKey(warning: SecurityWarningDTO): string {
  return warning.connector?.side ? `security-warnings.this-${warning.connector.side}` : 'security-warnings.this-connector';
}

/**
 * The security warnings of a connector, or of the sides of a history query, on its page: the OPC UA security settings, the
 * credentials sent without TLS. The same warnings as in the home page, ignored or not: ignoring one only hides it from the
 * home page. Only the enabled connectors and the running history queries have warnings (a stopped one sends nothing).
 */
@Component({
  selector: 'oi-connector-security-warnings',
  imports: [TranslateDirective],
  templateUrl: './connector-security-warnings.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ConnectorSecurityWarningsComponent {
  private readonly engineService = inject(EngineService);
  private readonly docsUrlService = inject(DocsUrlService);

  /** The connector, or the side of the history query (all its sides when `side` is null) */
  readonly connector = input.required<SecurityWarningConnectorReferenceDTO>();
  /** Whether the connector is enabled, or the history query running: the warnings are read again when it changes */
  readonly active = input.required<boolean>();

  private readonly warningsResource = rxResource({
    params: () => ({ connector: this.connector(), active: this.active() }),
    // a failed read shows no warning, instead of breaking the page
    stream: () => this.engineService.getSecurityWarnings().pipe(catchError(() => of([] as Array<SecurityWarningDTO>)))
  });

  readonly warnings = computed(() => {
    const connector = this.connector();
    const warnings = this.warningsResource.hasValue() ? this.warningsResource.value() : [];
    return warnings
      .filter(
        warning =>
          warning.connector?.type === connector.type &&
          warning.connector.id === connector.id &&
          (!connector.side || warning.connector.side === connector.side)
      )
      .map(warning => {
        const display = SECURITY_WARNING_DISPLAY[warning.warning];
        return { warning, display, subjectKey: toSubjectKey(warning), helpUrl: this.docsUrlService.resolve(display.helpPath) };
      });
  });
}
