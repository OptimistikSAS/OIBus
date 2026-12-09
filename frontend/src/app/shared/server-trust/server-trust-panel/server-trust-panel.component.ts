import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';
import { ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';

import { DatetimePipe } from '../../datetime.pipe';
import { ServerIdentityComponent } from '../server-identity/server-identity.component';

/**
 * The trust of a connector in the identity of its server, on the page of the connector: the identity trusted (the entry of
 * the certificate store its settings select, linked to the store), and the identity the connector refused (pending), to
 * review and trust. Folded, it is a sub-section of the settings of the connector: the identity refused shows, the identity
 * trusted is folded behind its name.
 */
@Component({
  selector: 'oi-server-trust-panel',
  templateUrl: './server-trust-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslateDirective, TranslatePipe, RouterLink, DatetimePipe, ServerIdentityComponent]
})
export class ServerTrustPanelComponent {
  readonly serverTrust = input.required<ServerTrustStateDTO>();
  /** The title of the panel, for a side of a history query */
  readonly titleKey = input('server-trust.panel.title');
  /** The messages of the identity refused, by status, for another client than a connector (the registration of OIBus) */
  readonly refusedKey = input('server-trust.panel.refused');
  /** Whether the panel is a sub-section of the settings, the identity trusted folded until opened */
  readonly folded = input(false);
  readonly review = output<PresentedServerIdentity>();
  /** Whether the identity trusted shows, when folded */
  readonly open = signal(false);
}
