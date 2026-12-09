import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { TranslatePipe } from '@ngx-translate/core';

import { FileTruncation } from '@oibus/shared/domain/south-connector.model';

import { FileSizePipe } from '../file-size.pipe';

/** Tells that a large file is tested from its start only: the part read, out of the size of the file when it is known */
@Component({
  selector: 'oi-truncated-file-notice',
  templateUrl: './truncated-file-notice.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, FileSizePipe]
})
export class TruncatedFileNoticeComponent {
  readonly truncation = input.required<FileTruncation>();
}
