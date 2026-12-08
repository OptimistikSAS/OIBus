import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  templateUrl: './confirmation-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, NgTemplateOutlet],
  styleUrl: './confirmation-modal.component.scss'
})
export class ConfirmationModalComponent {
  readonly activeModal = inject(NgbActiveModal);
  readonly message = signal('');
  readonly title = signal('');
  readonly yes = signal('');
  readonly no = signal('');
  readonly danger = signal(false);

  initialize(title: string, message: string, yes: string, no: string, danger = false) {
    this.title.set(title);
    this.message.set(message);
    this.yes.set(yes);
    this.no.set(no);
    this.danger.set(danger);
  }
}
