import type { ConfigurationWorkflowCommandDTO } from '../../shared/model/api/configuration-workflow.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { ConfigurationWorkflowCommand, ConfigurationWorkflowEntity } from '../model/configuration-workflow.model';
import type { ScanMode } from '../model/scan-mode.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type ConfigurationWorkflowRepository from '../repository/config/configuration-workflow.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import {
  checkAddedFields,
  checkPushedIdentityKeyFields,
  checkWorkflowMode,
  resolveIdentityKeyFields,
  resolvePushedFields
} from './configuration-workflow.utils';
import type OIAnalyticsRegistrationService from './oia/oianalytics-registration.service';
import { checkScanMode } from './utils';

/**
 * Service used for Configuration Workflows: CRUD orchestration only. Running a workflow (discovery, eligibility
 * filtering, identity-key diff, item create-update-orphan and/or OIAnalytics push) is handled elsewhere, in
 * ConfigurationWorkflowRunService.
 */
export default class ConfigurationWorkflowService {
  private readonly configurationWorkflowRepository: ConfigurationWorkflowRepository;
  private readonly southConnectorRepository: SouthConnectorRepository;
  private readonly scanModeRepository: ScanModeRepository;
  private readonly engine: DataStreamEngine;
  private readonly oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;

  constructor(
    configurationWorkflowRepository: ConfigurationWorkflowRepository,
    southConnectorRepository: SouthConnectorRepository,
    scanModeRepository: ScanModeRepository,
    engine: DataStreamEngine,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService
  ) {
    this.configurationWorkflowRepository = configurationWorkflowRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.scanModeRepository = scanModeRepository;
    this.engine = engine;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
  }

  findById(southId: string, workflowId: string): ConfigurationWorkflowEntity {
    this.checkSouthExists(southId);
    const workflow = this.configurationWorkflowRepository.findById(workflowId);
    if (!workflow) {
      throw new NotFoundError(`Configuration workflow "${workflowId}" not found`);
    }
    if (workflow.southId !== southId) {
      throw new NotFoundError(`Configuration workflow "${workflowId}" does not belong to south connector "${southId}"`);
    }
    return workflow;
  }

  findBySouthId(southId: string): Array<ConfigurationWorkflowEntity> {
    this.checkSouthExists(southId);
    return this.configurationWorkflowRepository.findBySouthId(southId);
  }

  create(southId: string, command: ConfigurationWorkflowCommandDTO, user: string): ConfigurationWorkflowEntity {
    this.checkSouthExists(southId);
    this.checkMode(command);
    this.checkNameNotTaken(southId, command.name, null);
    const scanMode = this.resolveScanMode(command.scanModeId);

    const workflowCommand: ConfigurationWorkflowCommand = {
      name: command.name,
      description: command.description ?? null,
      southId,
      discoveryScope: command.discoveryScope,
      identityKeyFields: resolveIdentityKeyFields(command),
      fieldProcesses: command.fieldProcesses,
      addedFields: command.addedFields,
      eligibilityFilter: command.eligibilityFilter,
      itemFieldMapping: command.itemFieldMapping,
      pushToOIAnalytics: command.pushToOIAnalytics,
      pushedFields: resolvePushedFields(command),
      scanMode,
      enabled: command.enabled
    };
    const created = this.configurationWorkflowRepository.create(workflowCommand, user);
    this.engine.reloadWorkflows(southId);
    return created;
  }

  update(southId: string, workflowId: string, command: ConfigurationWorkflowCommandDTO, user: string): ConfigurationWorkflowEntity {
    this.findById(southId, workflowId); // Ownership check (throws if not found / not owned by this south)
    this.checkMode(command);
    this.checkNameNotTaken(southId, command.name, workflowId);
    const scanMode = this.resolveScanMode(command.scanModeId);

    this.configurationWorkflowRepository.update(
      workflowId,
      {
        name: command.name,
        description: command.description ?? null,
        discoveryScope: command.discoveryScope,
        identityKeyFields: resolveIdentityKeyFields(command),
        fieldProcesses: command.fieldProcesses,
        addedFields: command.addedFields,
        eligibilityFilter: command.eligibilityFilter,
        itemFieldMapping: command.itemFieldMapping,
        pushToOIAnalytics: command.pushToOIAnalytics,
        pushedFields: resolvePushedFields(command),
        scanMode,
        enabled: command.enabled
      },
      user
    );

    const updated = this.configurationWorkflowRepository.findById(workflowId);
    if (!updated) {
      throw new NotFoundError(`Failed to update configuration workflow "${workflowId}"`);
    }
    this.engine.reloadWorkflows(southId);
    return updated;
  }

  delete(southId: string, workflowId: string, user: string): void {
    this.findById(southId, workflowId); // Ownership check
    this.configurationWorkflowRepository.delete(workflowId, user);
    this.engine.reloadWorkflows(southId);
  }

  private checkSouthExists(southId: string): void {
    const south = this.southConnectorRepository.findSouthById(southId);
    if (!south) {
      throw new NotFoundError(`South connector "${southId}" not found`);
    }
  }

  /** Remote doesn't require OIBus to already be registered with OIAnalytics to be saved - a workflow can be
   *  authored and scheduled ahead of registration - but a remote workflow saved while unregistered can never
   *  actually push anything yet, so that case is logged as a warning rather than rejected outright. */
  private checkMode(command: ConfigurationWorkflowCommandDTO): void {
    checkWorkflowMode(command);
    checkPushedIdentityKeyFields(command);
    checkAddedFields(command);
    if (command.pushToOIAnalytics && this.oIAnalyticsRegistrationService.getRegistrationSettings()?.status !== 'REGISTERED') {
      this.engine.logger.warn(
        `Configuration workflow "${command.name}" is set to push to OIAnalytics, but OIBus is not registered with OIAnalytics - ` +
          'nothing will be pushed until it is registered'
      );
    }
  }

  private checkNameNotTaken(southId: string, name: string, ignoreWorkflowId: string | null): void {
    const existing = this.configurationWorkflowRepository.findByNameAndSouthId(name, southId);
    if (existing && existing.id !== ignoreWorkflowId) {
      throw new OIBusValidationError(`A configuration workflow with name "${name}" already exists for this south connector`);
    }
  }

  private resolveScanMode(scanModeId: string | null): ScanMode | null {
    if (!scanModeId) {
      return null;
    }
    const scanModes = this.scanModeRepository.findAll();
    return checkScanMode(scanModes, scanModeId, null);
  }
}
