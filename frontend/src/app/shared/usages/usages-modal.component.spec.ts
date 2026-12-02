import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { EmptyRouteComponent } from '../../../test/empty-route.component';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { UsagesModalComponent } from './usages-modal.component';

describe('UsagesModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([{ path: '**', component: EmptyRouteComponent }]),
        { provide: NgbActiveModal, useValue: activeModal }
      ]
    });
  });

  test('should list what uses an element by category, and close when a link is followed', async () => {
    const fixture = TestBed.createComponent(UsagesModalComponent);
    fixture.componentInstance.prepare('Every minute', [
      {
        category: 'south',
        name: 'OPC UA',
        link: ['/south', 'southId'],
        details: [
          { key: 'engine.scan-mode.usage.items', params: { count: 12 } },
          { key: 'engine.scan-mode.usage.groups', params: { count: 1 } }
        ]
      },
      { category: 'history-query', name: 'Backfill', link: ['/history-queries', 'historyId'], details: [] }
    ]);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByRole('heading')).toHaveTextContent('What uses Every minute');
    await expect.element(root.getByTestId('usages-south')).toMatchTextContent('South (1)');
    await expect.element(root.getByTestId('usages-south')).toMatchTextContent('Items: 12Item groups: 1');
    await expect.element(root.getByTestId('usages-history-query')).toMatchTextContent('History query (1)');
    await expect.element(root.getByRole('link', { name: 'OPC UA' })).toHaveAttribute('href', '/south/southId');

    await root.getByRole('link', { name: 'Backfill' }).click();
    await root.getByRole('button', { name: 'Close' }).last().click();

    expect(activeModal.dismiss).toHaveBeenCalledTimes(2);
  });

  test('should tell an element is unused', async () => {
    const fixture = TestBed.createComponent(UsagesModalComponent);
    fixture.componentInstance.prepare('Every minute', []);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByText('Unused')).toBeVisible();
  });
});
