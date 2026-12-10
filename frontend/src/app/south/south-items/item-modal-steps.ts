import { Signal } from '@angular/core';
import { AbstractControl } from '@angular/forms';

import { compareSettings, countChanges, SettingSummary } from '../../shared/form/oibus-settings-summary/settings-summary';
import { WizardSteps } from '../../shared/modal-steps/wizard-steps';

/**
 * The steps of the history item modal, in order: the settings come first, to be tested right away. The data of a history
 * query goes to its own North, through its own transformers.
 */
export const HISTORY_ITEM_MODAL_STEPS = ['settings', 'general', 'review'] as const;
export type HistoryItemModalStep = (typeof HISTORY_ITEM_MODAL_STEPS)[number];

/** An item summed up, to tell what changed since it was saved: its general settings, and the settings of its connector type */
export interface ItemSummary {
  general: Array<SettingSummary>;
  settings: Array<SettingSummary>;
}

/** How many settings of an item changed since it was saved */
export function countItemChanges(summary: ItemSummary, saved: ItemSummary): number {
  return countChanges(compareSettings(summary.general, saved.general)) + countChanges(compareSettings(summary.settings, saved.settings));
}

/** The navigation between the steps of the item modals */
export class ItemModalSteps<S extends HistoryItemModalStep = HistoryItemModalStep> extends WizardSteps<S> {
  /**
   * @param steps the steps of the modal, in order
   * @param controlsOf the controls edited in a step
   * @param formEvents changes on every change of the form, so that the invalid steps are kept up to date
   */
  constructor(steps: ReadonlyArray<S>, controlsOf: (step: S) => Array<AbstractControl>, formEvents: Signal<unknown>) {
    super(steps, controlsOf, formEvents);
  }
}
