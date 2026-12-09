import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { EmptyRouteComponent } from '../../../../test/empty-route.component';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { provideCurrentUser } from '../../../shared/current-user-testing';
import { LoadedUsages } from '../../../shared/usages/usage';
import { TransformerDetailModalComponent } from './transformer-detail-modal.component';

const transformer = testData.transformers.customList[0];

describe('TransformerDetailModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([{ path: '**', component: EmptyRouteComponent }]),
        { provide: NgbActiveModal, useValue: activeModal }
      ]
    });
  });

  function createTester() {
    const fixture = TestBed.createComponent(TransformerDetailModalComponent);
    return { componentInstance: fixture.componentInstance, root: page.elementLocator(fixture.nativeElement) };
  }

  test('should show what a transformer transforms, its options, its code and what uses it', async () => {
    const tester = createTester();
    tester.componentInstance.prepare(
      {
        ...transformer,
        customCode: 'return input;',
        timeout: 2000,
        maxInputSize: 32,
        manifest: {
          ...transformer.manifest,
          attributes: [{ ...transformer.manifest, key: 'prefix', type: 'object', attributes: [] }]
        }
      },
      signal<LoadedUsages>({
        usages: [{ category: 'north', name: 'OIAnalytics', link: ['/north', 'northId'], details: [] }],
        unavailable: false
      })
    );

    await expect.element(tester.root.getByRole('heading', { level: 4 })).toHaveTextContent(transformer.name);
    await expect.element(tester.root.getByCss('#timeout')).toHaveTextContent('2000 ms');
    await expect.element(tester.root.getByCss('#max-input-size')).toHaveTextContent('32 MiB');
    await expect.element(tester.root.getByCss('#options')).toMatchTextContent('prefix');
    await expect.element(tester.root.getByCss('#code')).toHaveTextContent('return input;');
    await expect.element(tester.root.getByRole('link', { name: 'OIAnalytics' })).toHaveAttribute('href', '/north/northId');
    await expect.element(tester.root.getByRole('button', { name: 'Copy the code to clipboard' })).toBeVisible();
  });

  test('should tell a transformer has no option and is unused', async () => {
    const tester = createTester();
    tester.componentInstance.prepare(
      { ...transformer, manifest: { ...transformer.manifest, attributes: [] } },
      signal<LoadedUsages>({ usages: [], unavailable: false })
    );

    await expect.element(tester.root.getByText('No option')).toBeVisible();
    await expect.element(tester.root.getByText('Unused')).toBeVisible();
  });

  test('should be dismissed when closed, and closed to edit the transformer', async () => {
    const tester = createTester();
    tester.componentInstance.prepare(transformer, signal<LoadedUsages>({ usages: [], unavailable: false }));

    await tester.root.getByRole('button', { name: 'Close' }).last().click();
    expect(activeModal.dismiss).toHaveBeenCalledOnce();

    await tester.root.getByRole('button', { name: 'Edit' }).click();
    expect(activeModal.close).toHaveBeenCalledOnce();
  });

  test('should follow the usages while they are loaded', async () => {
    const tester = createTester();
    const usages = signal<LoadedUsages>({ usages: null, unavailable: false });
    tester.componentInstance.prepare(transformer, usages);

    await expect.element(tester.root.getByRole('status', { name: 'Loading what uses it' })).toBeVisible();

    usages.set({
      usages: [{ category: 'history-query', name: 'Backfill', link: ['/history-queries', 'historyId'], details: [] }],
      unavailable: false
    });

    await expect.element(tester.root.getByRole('link', { name: 'Backfill' })).toBeVisible();
  });
});
