import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { OIBusRecord } from '@oibus/shared/common/content.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { WorkflowRecordsPreviewComponent } from './workflow-records-preview.component';

class WorkflowRecordsPreviewComponentTester {
  readonly fixture = TestBed.createComponent(WorkflowRecordsPreviewComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly search = this.root.getByCss('.records-search');
  readonly count = this.root.getByCss('.records-count');
  readonly none = this.root.getByCss('.records-none');
  readonly headers = this.root.getByCss('thead th');
  readonly rows = this.root.getByCss('tbody tr');
  readonly pagination = this.root.getByCss('oi-pagination');
  readonly processButtons = this.root.getByCss('.process-field');

  show(records: Array<OIBusRecord>, pageSize?: number) {
    this.fixture.componentRef.setInput('records', records);
    if (pageSize) {
      this.fixture.componentRef.setInput('pageSize', pageSize);
    }
    this.fixture.detectChanges();
  }
}

function sensors(count: number): Array<OIBusRecord> {
  return Array.from({ length: count }, (_, index) => ({
    id: `ns=1;s=Sensor${index}`,
    path: `Plant/${index % 2 === 0 ? 'Reactor' : 'Boiler'}/Sensor${index}`,
    unit: index % 2 === 0 ? '°C' : 'bar'
  }));
}

describe('WorkflowRecordsPreviewComponent', () => {
  let tester: WorkflowRecordsPreviewComponentTester;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    tester = new WorkflowRecordsPreviewComponentTester();
  });

  test('should show the fields of the records as columns, with their values', async () => {
    tester.show(sensors(3));

    await expect.element(tester.headers).toHaveLength(3);
    await expect.element(tester.headers.nth(1)).toHaveTextContent('path');
    await expect.element(tester.rows).toHaveLength(3);
    await expect.element(tester.rows.nth(1)).toMatchTextContent('Plant/Boiler/Sensor1');
    await expect.element(tester.count).toHaveTextContent('Records shown: 3 of 3');
    await expect.element(tester.pagination.getByRole('link')).toHaveLength(0);
  });

  test('should scroll many columns horizontally in their container, rather than squeezing them or widening the page', async () => {
    const host: HTMLElement = tester.fixture.nativeElement;
    host.style.display = 'block';
    host.style.width = '600px';
    const record: OIBusRecord = { short: 'x', long: 'ns=1;s=' + 'Plant.Reactor.'.repeat(10) };
    for (let index = 0; index < 12; index++) {
      record[`field${index}`] = `ns=1;s=Plant/Reactor/Sensor${index}`;
    }

    tester.show([record]);

    await expect.element(tester.headers).toHaveLength(14);
    const container = tester.root.getByCss('.records-table-container').element();
    expect(container.scrollWidth).toBeGreaterThan(container.clientWidth);
    expect(host.scrollWidth).toBe(host.clientWidth);
    // a value is not wrapped while it fits, and wraps beyond 24rem
    const values = tester.root.getByCss('.record-value');
    const height = (index: number) => values.nth(index).element().getBoundingClientRect().height;
    expect(height(2)).toBe(height(0));
    expect(height(1)).toBeGreaterThan(height(0));
    expect(values.nth(1).element().getBoundingClientRect().width).toBeLessThanOrEqual(24 * 16);
  });

  test('should only have buttons to process the fields when the records are processable, highlighting the processed ones', async () => {
    tester.show(sensors(3));
    await expect.element(tester.processButtons).not.toBeInTheDocument();

    tester.fixture.componentRef.setInput('processable', true);
    tester.fixture.componentRef.setInput('processedFields', ['unit']);
    const processed: Array<string> = [];
    tester.fixture.componentInstance.processField.subscribe(field => processed.push(field));

    await expect.element(tester.processButtons).toHaveLength(3);
    await expect
      .element(tester.root.getByRole('button', { name: 'Set up the processing of the field unit' }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect
      .element(tester.root.getByRole('button', { name: 'Set up the processing of the field path' }))
      .toHaveAttribute('aria-pressed', 'false');
    await tester.root.getByRole('button', { name: 'Set up the processing of the field path' }).click();
    expect(processed).toEqual(['path']);
  });

  test('should paginate the records', async () => {
    tester.show(sensors(25), 10);

    await expect.element(tester.rows).toHaveLength(10);
    await expect.element(tester.rows.nth(0)).toMatchTextContent('Sensor0');
    await expect.element(tester.pagination).toBeInTheDocument();

    await tester.root.getByRole('link', { name: '3' }).click();

    await expect.element(tester.rows).toHaveLength(5);
    await expect.element(tester.rows.nth(0)).toMatchTextContent('Sensor20');
  });

  test('should search the values of every field, back to the first page', async () => {
    tester.show(sensors(25), 10);
    await tester.root.getByRole('link', { name: '2' }).click();

    await tester.search.fill('boiler');

    // the odd ones are in the Boiler: 12 of 25
    await expect.element(tester.count).toHaveTextContent('Records shown: 12 of 25');
    await expect.element(tester.rows).toHaveLength(10);
    await expect.element(tester.rows.nth(0)).toMatchTextContent('Sensor1');

    await tester.search.fill('BAR');
    await expect.element(tester.count).toHaveTextContent('Records shown: 12 of 25');
    await tester.search.fill('Sensor24');
    await expect.element(tester.rows).toHaveLength(1);
    await expect.element(tester.pagination.getByRole('link')).toHaveLength(0);
  });

  test('should say when no record matches the search, and show them all again when it is cleared', async () => {
    tester.show(sensors(3));

    await tester.search.fill('nothing like this');

    await expect.element(tester.none).toHaveTextContent('No record matches the search');
    await expect.element(tester.rows).not.toBeInTheDocument();

    await tester.search.fill('');
    await expect.element(tester.rows).toHaveLength(3);
  });

  test('should search a record with an empty value without failing', async () => {
    tester.show([
      { id: 'a', unit: null },
      { id: 'b', unit: 'bar' }
    ]);

    await tester.search.fill('bar');

    await expect.element(tester.rows).toHaveLength(1);
  });
});
