import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { RequiredFieldDirective } from './required-field.directive';

@Component({
  selector: 'oi-test-required-field-component',
  template: `
    <form [formGroup]="form">
      <input class="form-control" id="name" formControlName="name" />
      <input class="form-control" id="description" formControlName="description" />
      <input type="checkbox" class="form-check-input" id="enabled" formControlName="enabled" />
      <input class="form-control" id="standalone" [formControl]="standalone" />
    </form>
  `,
  imports: [ReactiveFormsModule, RequiredFieldDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class FormComponent {
  readonly form = new FormGroup({
    name: new FormControl('', Validators.required),
    description: new FormControl(''),
    enabled: new FormControl(false, Validators.requiredTrue)
  });
  readonly standalone = new FormControl('', Validators.required);
}

class FormComponentTester {
  readonly fixture = TestBed.createComponent(FormComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly name = this.root.getByCss('#name');
  readonly description = this.root.getByCss('#description');
  readonly enabled = this.root.getByCss('#enabled');
  readonly standalone = this.root.getByCss('#standalone');
}

describe('RequiredFieldDirective', () => {
  let tester: FormComponentTester;

  beforeEach(() => {
    tester = new FormComponentTester();
  });

  test('should flag the fields which must be filled', async () => {
    await expect.element(tester.name).toHaveClass('oi-required');
    await expect.element(tester.name).toHaveAttribute('aria-required', 'true');
    await expect.element(tester.standalone).toHaveClass('oi-required');
    await expect.element(tester.description).not.toHaveClass('oi-required');
    await expect.element(tester.description).not.toHaveAttribute('aria-required');
  });

  test('should not flag a check box, which always has a value', async () => {
    tester.fixture.componentInstance.form.controls.enabled.addValidators(Validators.required);
    tester.fixture.componentInstance.form.updateValueAndValidity();
    await expect.element(tester.enabled).not.toHaveClass('oi-required');
    await expect.element(tester.enabled).not.toHaveAttribute('aria-required');
  });

  test('should not flag a disabled field', async () => {
    await expect.element(tester.name).toHaveClass('oi-required');

    tester.fixture.componentInstance.form.controls.name.disable();

    await expect.element(tester.name).not.toHaveClass('oi-required');
  });
});
