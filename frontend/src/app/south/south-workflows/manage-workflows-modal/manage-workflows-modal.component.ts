import { ChangeDetectionStrategy, Component, computed, inject, signal, WritableSignal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { NgbActiveModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { map, Observable, of, switchMap, tap } from 'rxjs';

import { ConfigurationWorkflowCommandDTO } from '@oibus/shared/api/configuration-workflow.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthConnectorItemCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { SouthItemSettings, SouthSettings } from '@oibus/shared/connector/south-settings.model';

import { ConfigurationWorkflowService } from '../../../services/configuration-workflow.service';
import { ScanModeService } from '../../../services/scan-mode.service';
import { ConfirmationService } from '../../../shared/confirmation.service';
import { DescribedNameComponent } from '../../../shared/described-name/described-name.component';
import { EmptyStateComponent } from '../../../shared/empty-state/empty-state.component';
import { extractErrorMessage } from '../../../shared/extract-error-message';
import { withCreated } from '../../../shared/form/select-or-create/select-or-create.component';
import { ModalService } from '../../../shared/modal.service';
import { NotificationService } from '../../../shared/notification.service';
import { ResizableColumnsDirective } from '../../../shared/resizable-columns.directive';
import { SouthItemGroups } from '../../south-items/south-item-groups';
import EditWorkflowModalComponent, { openExploreWizard } from '../edit-workflow-modal/edit-workflow-modal.component';
import { ExploreWizardOptions, ExploreWizardResult, workflowNodeIds } from '../edit-workflow-modal/explore-wizard';
import { toConfigurationWorkflowCommand } from '../workflow-command';
import { WorkflowCreationService } from '../workflow-creation.service';

/** What the modal closes with when the wizard it opened gave items to add, or the item to complete: the page handles them. */
export type ExploreAndSyncResult = Extract<ExploreWizardResult, { kind: 'items' | 'item' }>;

/**
 * The home of the Explore and sync button of a south connector with discovery: it starts exploring the data source (in the
 * wizard, to add items from the nodes or keep them in sync), and lists the connector's Configuration Workflows, to edit,
 * duplicate, run or delete them. Editing one goes on in the same wizard, from its Explore step. The workflows are kept in one
 * of two modes (like ManageGroupsModalComponent's
 * own directSave):
 * - direct (prepareForDirectSave, from south-detail): every change is saved straight through the REST
 *   endpoints, and a workflow can also be run now and have its run history opened.
 * - in memory (prepareForInMemory, from edit-south): add/edit/duplicate/delete only update the signal the
 *   page owns (saved along with the connector itself). No run, no history - there may not even be a
 *   persisted connector/workflow to run yet.
 * A workflow is previewed in the Review step of its wizard, as edited, against the page's current settings.
 * Both modes display the same command shape - persisted DTOs are converted on load.
 */
@Component({
  selector: 'oi-manage-workflows-modal',
  templateUrl: './manage-workflows-modal.component.html',
  styleUrl: './manage-workflows-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ResizableColumnsDirective,
    TranslateDirective,
    TranslatePipe,
    NgbTooltip,
    ReactiveFormsModule,
    DescribedNameComponent,
    EmptyStateComponent
  ]
})
export default class ManageWorkflowsModalComponent {
  private modal = inject(NgbActiveModal);
  private modalService = inject(ModalService);
  private configurationWorkflowService = inject(ConfigurationWorkflowService);
  private confirmationService = inject(ConfirmationService);
  private notificationService = inject(NotificationService);
  private workflowCreationService = inject(WorkflowCreationService);
  private router = inject(Router);
  private fb = inject(NonNullableFormBuilder);
  private readonly scanModeService = inject(ScanModeService);

  readonly directSave = signal(true);
  /** The connector id - or `create` for a connector being created (in-memory mode only). */
  private southId!: string;
  private southSettings!: SouthSettings;
  private readonly loadedScanModes = signal<Array<ScanModeDTO>>([]);
  /** With the scan modes created from the modals opened from this one */
  private readonly scanModes = computed(() => withCreated(this.loadedScanModes(), this.scanModeService.created()));
  private groups!: SouthItemGroups;
  private manifest!: SouthConnectorManifest;
  /** The items of the connector, which the items added from the explored nodes can't share their name with */
  private existingItems: ReadonlyArray<{ name: string; settings: SouthItemSettings }> = [];
  /**
   * Where the workflows are kept: in in-memory mode, edit-south's own signal, so that the page gets the changes made
   * here, and this modal shows the ones made by the page (a deleted group is unmapped from the workflows); in direct
   * mode, the workflows loaded from the API.
   */
  private readonly workflowSource = signal<WritableSignal<Array<ConfigurationWorkflowCommandDTO>>>(signal([]));
  readonly workflows = computed(() => this.workflowSource()());
  readonly loading = signal(true);
  readonly runningWorkflowId = signal<string | null>(null);

  // A manual run can create/update items directly on the south connector this modal was opened from -
  // called after each successful "Run now" so the display page behind this modal reflects them, without
  // this modal (which only has its own point-in-time snapshot of the connector) needing to know how.
  private onWorkflowRun?: () => void;
  /**
   * Direct mode: saves the items the wizard adds from the explored nodes, before it closes - it stays open when they can't be.
   * Without it, this modal closes with the items, for the page to save.
   */
  private saveItems?: (commands: Array<SouthConnectorItemCommandDTO>) => Observable<unknown>;

  readonly searchControl = this.fb.control(null as string | null);
  private readonly searchText = toSignal(this.searchControl.valueChanges, { initialValue: this.searchControl.value });
  readonly displayedWorkflows = computed(() => {
    const searchText = (this.searchText() || '').toLowerCase();
    return this.workflows().filter(workflow => !searchText || workflow.name.toLowerCase().includes(searchText));
  });

  /** Direct mode: workflows are loaded from, and every change saved to, the REST endpoints. */
  prepareForDirectSave(
    southId: string,
    southSettings: SouthSettings,
    scanModes: Array<ScanModeDTO>,
    manifest: SouthConnectorManifest,
    groups: SouthItemGroups,
    existingItems: ReadonlyArray<{ name: string; settings: SouthItemSettings }>,
    onWorkflowRun?: () => void,
    saveItems?: (commands: Array<SouthConnectorItemCommandDTO>) => Observable<unknown>
  ) {
    this.directSave.set(true);
    this.southId = southId;
    this.southSettings = southSettings;
    this.loadedScanModes.set(scanModes);
    this.manifest = manifest;
    this.groups = groups;
    this.existingItems = existingItems;
    this.onWorkflowRun = onWorkflowRun;
    this.saveItems = saveItems;
    this.loading.set(true);
    this.workflowSource.set(signal([]));
    this.configurationWorkflowService.list(this.southId).subscribe(workflows => {
      this.workflowSource().set(workflows.map(workflow => toConfigurationWorkflowCommand(workflow)));
      this.loading.set(false);
    });
  }

  /**
   * In-memory mode: `workflows` is the page's own signal, updated by this modal. `southId` is the connector id,
   * or `create` for a connector being created - only used to test/preview against `southSettings`.
   */
  prepareForInMemory(
    workflows: WritableSignal<Array<ConfigurationWorkflowCommandDTO>>,
    southId: string,
    southSettings: SouthSettings,
    scanModes: Array<ScanModeDTO>,
    manifest: SouthConnectorManifest,
    groups: SouthItemGroups,
    existingItems: ReadonlyArray<{ name: string; settings: SouthItemSettings }>
  ) {
    this.directSave.set(false);
    this.workflowSource.set(workflows);
    this.southId = southId;
    this.southSettings = southSettings;
    this.loadedScanModes.set(scanModes);
    this.manifest = manifest;
    this.groups = groups;
    this.existingItems = existingItems;
    this.onWorkflowRun = undefined;
    this.saveItems = undefined;
    this.loading.set(false);
  }

  close() {
    this.modal.close();
  }

  getScanModeName(workflow: ConfigurationWorkflowCommandDTO): string | null {
    if (!workflow.scanModeId) {
      return null;
    }
    return this.scanModes().find(scanMode => scanMode.id === workflow.scanModeId)?.name ?? null;
  }

  /** Translation key for this workflow's mode badge - local (create/update items) or remote (push to OIAnalytics). */
  getModeKey(workflow: ConfigurationWorkflowCommandDTO): string {
    return workflow.pushToOIAnalytics ? 'south.workflows.mode-remote' : 'south.workflows.mode-local';
  }

  /** The modal saves the workflow as told before it closes: it stays open when it can't be */
  private openEditModal(save: (command: ConfigurationWorkflowCommandDTO) => Observable<ConfigurationWorkflowCommandDTO>) {
    const modalRef = this.modalService.open(EditWorkflowModalComponent, { size: 'xl', backdrop: 'static' });
    const component: EditWorkflowModalComponent = modalRef.componentInstance;
    component.directSave = this.directSave();
    component.saveWorkflow = save;
    return component;
  }

  /** Whether the connector is a SQL database: its synchronisations push the records of a query, there is no item to keep in sync */
  get isDatabase(): boolean {
    return this.manifest.discovery?.kind === 'query';
  }

  /** Whether the workflows discover from nodes, which are checked in the wizard (rather than from a query) */
  private get treeBased(): boolean {
    return this.manifest.discovery?.kind === 'tree';
  }

  /** What the wizard needs to explore the data source, and to create or edit the workflows from its nodes */
  private exploreOptions(extra: Partial<ExploreWizardOptions> = {}): ExploreWizardOptions {
    return {
      southId: this.southId,
      exploreConnectorId: this.southId === 'create' ? null : this.southId,
      southSettings: this.southSettings,
      manifest: this.manifest,
      schedule: { scanModes: this.scanModes(), groups: this.groups },
      existingItems: this.existingItems,
      sync: { directSave: this.directSave(), existingWorkflows: this.workflows(), save: command => this.saveWorkflow(command) },
      ...(this.saveItems ? { saveItems: this.saveItems } : {}),
      ...extra
    };
  }

  /**
   * The wizard saves its workflow before it closes (see `saveWorkflow`), and the items it adds when the page told how; the
   * items it gives otherwise, and the item to complete, are the page's: this modal closes with them.
   */
  private runWizard(options: ExploreWizardOptions) {
    openExploreWizard(this.modalService, options).subscribe(result => {
      if (result.kind === 'items' && options.saveItems) {
        // saved already: the page shows them once reloaded
        this.modal.close();
      } else if (result.kind === 'items' || result.kind === 'item') {
        const closed: ExploreAndSyncResult = result;
        this.modal.close(closed);
      }
    });
  }

  onExplore() {
    this.runWizard(this.exploreOptions());
  }

  onAdd() {
    if (this.treeBased) {
      this.runWizard(this.exploreOptions({ syncOnly: true }));
      return;
    }
    const component = this.openEditModal(command => this.createWorkflow(command));
    component.prepareForCreation(this.scanModes(), this.workflows(), this.manifest, this.southId, this.southSettings, this.groups);
  }

  onEdit(workflow: ConfigurationWorkflowCommandDTO) {
    if (this.treeBased) {
      this.runWizard(this.exploreOptions({ workflow: { command: workflow, mode: 'edit' } }));
      return;
    }
    const component = this.openEditModal(command => this.updateWorkflow(workflow.id!, command));
    component.prepareForEdition(this.scanModes(), this.workflows(), this.manifest, workflow, this.southId, this.southSettings, this.groups);
  }

  onDuplicate(workflow: ConfigurationWorkflowCommandDTO) {
    if (this.treeBased) {
      this.runWizard(this.exploreOptions({ workflow: { command: workflow, mode: 'copy' } }));
      return;
    }
    const component = this.openEditModal(command => this.createWorkflow(command));
    component.prepareForCopy(this.scanModes(), this.workflows(), this.manifest, workflow, this.southId, this.southSettings, this.groups);
  }

  /** A workflow of the wizard is one of the list when it has its id, a new one otherwise */
  private saveWorkflow(command: ConfigurationWorkflowCommandDTO): Observable<ConfigurationWorkflowCommandDTO> {
    if (command.id && this.workflows().some(workflow => workflow.id === command.id)) {
      return this.updateWorkflow(command.id, command);
    }
    return this.createWorkflow(command);
  }

  /** Saves the workflow (in memory, or through the API) and lists it once saved - the subscriber being the modal that edits it */
  private updateWorkflow(workflowId: string, command: ConfigurationWorkflowCommandDTO): Observable<ConfigurationWorkflowCommandDTO> {
    const save$: Observable<ConfigurationWorkflowCommandDTO> = this.directSave()
      ? this.configurationWorkflowService
          .update(this.southId, workflowId, command)
          .pipe(map(updated => toConfigurationWorkflowCommand(updated)))
      : of({ ...command, id: workflowId });
    return save$.pipe(
      tap(updated => {
        this.workflowSource().update(workflows => workflows.map(w => (w.id === workflowId ? updated : w)));
        if (this.directSave()) {
          this.notificationService.success('south.workflows.updated');
        }
      })
    );
  }

  private createWorkflow(command: ConfigurationWorkflowCommandDTO): Observable<ConfigurationWorkflowCommandDTO> {
    return this.workflowCreationService
      .save(this.southId, command, this.directSave())
      .pipe(tap(created => this.workflowSource().update(workflows => [...workflows, created])));
  }

  /** What a workflow discovers from, for the list: its nodes, the whole data source, or a query */
  getScope(workflow: ConfigurationWorkflowCommandDTO): { key: string; params: { count: number } } {
    const nodeIds = workflowNodeIds(workflow.discoveryScope);
    if (nodeIds === null) {
      return { key: 'south.workflows.scope-query', params: { count: 0 } };
    }
    return nodeIds.length === 0
      ? { key: 'south.workflows.scope-all', params: { count: 0 } }
      : { key: 'south.workflows.scope-nodes', params: { count: nodeIds.length } };
  }

  onDelete(workflow: ConfigurationWorkflowCommandDTO) {
    const confirmation$ = this.confirmationService.confirm({
      messageKey: 'south.workflows.confirm-deletion',
      danger: true,
      interpolateParams: { name: workflow.name }
    });
    const removeFromList = () => this.workflowSource().update(workflows => workflows.filter(w => w.id !== workflow.id));
    if (!this.directSave()) {
      confirmation$.subscribe(() => removeFromList());
      return;
    }
    confirmation$.pipe(switchMap(() => this.configurationWorkflowService.delete(this.southId, workflow.id!))).subscribe({
      next: () => {
        removeFromList();
        this.notificationService.success('south.workflows.deleted');
      },
      error: error => {
        this.notificationService.error('south.workflows.delete-error', { error: extractErrorMessage(error) });
      }
    });
  }

  onRunNow(workflow: ConfigurationWorkflowCommandDTO) {
    if (!this.directSave()) {
      return;
    }
    this.runningWorkflowId.set(workflow.id);
    this.configurationWorkflowService.runNow(this.southId, workflow.id!).subscribe({
      next: () => {
        this.runningWorkflowId.set(null);
        this.notificationService.success('south.workflows.run-now-success');
        // A manual run may have created/updated items directly on the connector - refresh the display
        // page behind this modal so they show up without needing to close and reopen anything.
        this.onWorkflowRun?.();
      },
      error: error => {
        this.runningWorkflowId.set(null);
        this.notificationService.error('south.workflows.run-now-error', { error: extractErrorMessage(error) });
      }
    });
  }

  onViewHistory(workflow: ConfigurationWorkflowCommandDTO) {
    if (!this.directSave()) {
      return;
    }
    this.modal.close();
    this.router.navigate(['/south', this.southId, 'workflows', workflow.id, 'history']);
  }
}
