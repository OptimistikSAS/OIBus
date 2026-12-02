import { DateTime } from 'luxon';

import { ScanModeCommandDTO, ScanModeNextExecutionsDTO, ValidatedCronExpression } from '../../shared/model/api/scan-mode.model';
import { Instant } from '../../shared/model/common/types';
import { ScanModeUsage } from '../../shared/model/domain/scan-mode.model';

import DataStreamEngine from '../engine/data-stream-engine';
import { ScanMode } from '../model/scan-mode.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import SouthCacheRepository from '../repository/cache/south-cache.repository';
import ScanModeRepository from '../repository/config/scan-mode.repository';
import SouthConnectorRepository from '../repository/config/south-connector.repository';
import JoiValidator from '../web-server/controllers/validators/joi.validator';
import { scanModeSchema } from '../web-server/controllers/validators/oibus-validation-schema';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { hasScheduleChanged, nextScanModeExecutions } from './scan-mode.utils';
import { nextCronTick, validateCronExpression } from './utils';
export { toScanModeDTO } from './scan-mode-dto.utils';

export default class ScanModeService {
  constructor(
    protected readonly validator: JoiValidator,
    private scanModeRepository: ScanModeRepository,
    private southConnectorRepository: SouthConnectorRepository,
    private southCacheRepository: SouthCacheRepository,
    private oIAnalyticsMessageService: OIAnalyticsMessageService,
    private dataStreamEngine: DataStreamEngine
  ) {}

  list(): Array<ScanMode> {
    return this.scanModeRepository.findAll();
  }

  findById(scanModeId: string): ScanMode {
    const scanMode = this.scanModeRepository.findById(scanModeId);
    if (!scanMode) {
      throw new NotFoundError(`Scan mode "${scanModeId}" not found`);
    }
    return scanMode;
  }

  async create(command: ScanModeCommandDTO, createdBy: string): Promise<ScanMode> {
    await this.validator.validate(scanModeSchema, command);

    // Check for unique name
    const existingScanModes = this.scanModeRepository.findAll();
    if (existingScanModes.some(sm => sm.name === command.name)) {
      throw new OIBusValidationError(`Scan mode name "${command.name}" already exists`);
    }

    const scanMode = this.scanModeRepository.create(command, createdBy);
    await this.dataStreamEngine.createScanMode(scanMode);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    return scanMode;
  }

  async update(scanModeId: string, command: ScanModeCommandDTO, updatedBy: string): Promise<void> {
    await this.validator.validate(scanModeSchema, command);
    const oldScanMode = this.findById(scanModeId);

    // Check for unique name (excluding current entity)
    if (command.name !== oldScanMode.name) {
      const existingScanModes = this.scanModeRepository.findAll();
      if (existingScanModes.some(sm => sm.id !== scanModeId && sm.name === command.name)) {
        throw new OIBusValidationError(`Scan mode name "${command.name}" already exists`);
      }
    }

    this.scanModeRepository.update(oldScanMode.id, command, updatedBy);
    const newScanMode = this.findById(scanModeId);
    if (hasScheduleChanged(oldScanMode, newScanMode)) {
      await this.dataStreamEngine.updateScanMode(newScanMode);
    }
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  /** What uses the scan modes: the souths, norths and history queries, for each purpose (the unused scan modes are absent) */
  findAllUsages(): Array<ScanModeUsage> {
    return this.scanModeRepository.findAllUsages();
  }

  /** The next executions of every scan mode (but the subscription one), as many as asked when the schedule allows */
  findAllNextExecutions(count: number): Array<ScanModeNextExecutionsDTO> {
    const now = DateTime.utc();
    return this.scanModeRepository
      .findAll()
      .filter(scanMode => scanMode.id !== 'subscription')
      .map(scanMode => ({
        scanModeId: scanMode.id,
        nextExecutions: nextScanModeExecutions(
          scanMode,
          now,
          count,
          this.dataStreamEngine.getIntervalOrigin(scanMode.id),
          nextCronTick
        ).map(execution => execution.toUTC().toISO() as Instant)
      }));
  }

  delete(scanModeId: string, userId: string): void {
    const scanMode = this.findById(scanModeId);
    const usages = this.scanModeRepository.findUsages(scanMode.id);
    if (usages.length > 0) {
      // the items, groups, norths and history queries refer to it: it cannot be deleted from under them
      const users = [...new Set(usages.map(usage => `${usage.type} "${usage.name}"`))];
      throw new OIBusValidationError(`Scan mode "${scanMode.name}" is used by ${users.join(', ')}`);
    }
    this.scanModeRepository.delete(scanMode.id, userId);
    this.dataStreamEngine.deleteScanMode(scanMode.id);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
  }

  verifyCron(command: { cron: string }): ValidatedCronExpression {
    return validateCronExpression(command.cron);
  }
}
