import { PercentPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';

import { TranslateDirective } from '@ngx-translate/core';

import { EngineMetrics } from '@oibus/shared/domain/engine.model';

import { EngineService } from '../../services/engine.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DurationPipe } from '../../shared/duration.pipe';
import { FileSizePipe } from '../../shared/file-size.pipe';
import { NotificationService } from '../../shared/notification.service';

@Component({
  selector: 'oib-engine-metrics',
  imports: [TranslateDirective, PercentPipe, FileSizePipe, DatetimePipe, DurationPipe],
  templateUrl: './engine-metrics.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './engine-metrics.component.scss'
})
export class EngineMetricsComponent {
  private readonly engineService = inject(EngineService);
  private readonly notificationService = inject(NotificationService);

  readonly metrics = input.required<EngineMetrics>();
  /** All the metrics, with their minimum and maximum since they are counted, instead of the key ones */
  readonly advanced = signal(false);

  resetMetrics() {
    this.engineService.resetEngineMetrics().subscribe(() => {
      this.notificationService.success('engine.monitoring.metrics-reset');
    });
  }
}
