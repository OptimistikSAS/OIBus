import { signal } from '@angular/core';
import { FormControl, Validators } from '@angular/forms';

import { describe, expect, test } from 'vitest';

import { WizardSteps } from './wizard-steps';

type Step = 'general' | 'south' | 'items' | 'north' | 'review';
const STEPS: Array<Step> = ['general', 'south', 'items', 'north', 'review'];

describe('WizardSteps', () => {
  test('should open the next step once the current one is valid', () => {
    const name = new FormControl('', Validators.required);
    const steps = new WizardSteps<Step>(STEPS, step => (step === 'general' ? [name] : []), signal(null));

    steps.next();
    expect(steps.current()).toBe('general');
    expect(name.touched).toBe(true);

    name.setValue('name');
    steps.next();
    expect(steps.current()).toBe('south');
    steps.back();
    expect(steps.current()).toBe('general');
  });

  test('should pass over the skipped steps with Next and Back', () => {
    const skipped = signal<Array<Step>>(['south', 'items']);
    const steps = new WizardSteps<Step>(STEPS, () => [], signal(null), false, skipped);

    expect(steps.following('general')).toBe('north');
    steps.next();
    expect(steps.current()).toBe('north');
    steps.back();
    expect(steps.current()).toBe('general');

    // a skipped step can still be opened, Next and Back leaving it as from any other
    steps.current.set('south');
    steps.next();
    expect(steps.current()).toBe('north');
    steps.current.set('items');
    steps.back();
    expect(steps.current()).toBe('general');

    // the steps skipped can change
    skipped.set(['south', 'items', 'north']);
    expect(steps.following('general')).toBe('review');
    steps.current.set('review');
    steps.back();
    expect(steps.current()).toBe('general');
  });

  test('should stay on the first step going back, and on the last one going on', () => {
    const steps = new WizardSteps<Step>(STEPS, () => [], signal(null), false, signal(['general']));

    steps.current.set('south');
    steps.back();
    expect(steps.current()).toBe('general');
    expect(steps.following('review')).toBe('review');
  });
});
