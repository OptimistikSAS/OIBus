import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { provideCurrentUser } from '../current-user-testing';
import { PipelineActionsDirective, TransformerTestResultComponent } from './transformer-test-result.component';

@Component({
  selector: 'oi-test-transformer-test-result-actions',
  template: `
    <oi-transformer-test-result [raw]="raw" [hasTransformer]="hasTransformer()">
      <button type="button" oiPipelineActions id="action">Action</button>
    </oi-transformer-test-result>
  `,
  imports: [TransformerTestResultComponent, PipelineActionsDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class ActionsTestComponent {
  readonly raw = { type: 'file', content: 'raw content' } as const;
  readonly hasTransformer = signal(false);
}

class TransformerTestResultComponentTester {
  readonly fixture = TestBed.createComponent(TransformerTestResultComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly stages = this.root.getByCss('.pipeline-stage');
  readonly rawStage = this.stages.nth(0);
  readonly outputStage = this.root.getByCss('.pipeline-stage-output');
}

describe('TransformerTestResultComponent', () => {
  let tester: TransformerTestResultComponentTester;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting(), provideCurrentUser()] });
    tester = new TransformerTestResultComponentTester();
  });

  test('should show only the raw stage when there is no transformer', async () => {
    tester.fixture.componentRef.setInput('raw', { type: 'file', content: 'raw content' });

    await expect.element(tester.stages).toHaveLength(1);
    await expect.element(tester.rawStage.getByCss('.pipeline-caption')).toMatchTextContent(/^Raw result/);
    await expect.element(tester.rawStage).toMatchTextContent(/raw content/);
  });

  test('should show the raw and output stages in tabs once a transformer is involved, the output first', async () => {
    tester.fixture.componentRef.setInput('raw', { type: 'file', content: 'raw content' });
    tester.fixture.componentRef.setInput('hasTransformer', true);
    tester.fixture.componentRef.setInput('output', { type: 'file', content: 'transformed content' });
    const tabs = tester.root.getByRole('tablist', { name: 'Show' });

    await expect.element(tester.stages).toHaveLength(2);
    await expect.element(tabs.getByRole('tab', { name: 'Transformer output' })).toHaveAttribute('aria-selected', 'true');
    await expect.element(tester.outputStage.getByCss('.pipeline-caption')).toMatchTextContent(/^Transformer output/);
    await expect.element(tester.outputStage).toMatchTextContent(/transformed content/);
    await expect.element(tester.rawStage).not.toBeVisible();

    await tabs.getByRole('tab', { name: 'Raw result' }).click();
    await expect.element(tester.rawStage).toBeVisible();
    await expect.element(tester.outputStage).not.toBeVisible();
  });

  test('should not offer tabs without transformer', async () => {
    tester.fixture.componentRef.setInput('raw', { type: 'file', content: 'raw content' });

    await expect.element(tester.rawStage).toBeVisible();
    await expect.element(tester.root.getByRole('tablist')).not.toBeInTheDocument();
  });

  test('should show both stages side by side in full screen, and close it', async () => {
    tester.fixture.componentRef.setInput('raw', { type: 'file', content: 'raw content' });
    tester.fixture.componentRef.setInput('hasTransformer', true);
    tester.fixture.componentRef.setInput('output', { type: 'file', content: 'transformed content' });
    const fullScreen = tester.root.getByRole('dialog', { name: 'Test result' });
    const expand = tester.root.getByRole('button', { name: 'Full screen' });

    await expand.click();

    await expect.element(fullScreen).toBeVisible();
    await expect.element(tester.rawStage).toBeVisible();
    await expect.element(tester.outputStage).toBeVisible();
    await expect.element(tester.root.getByRole('tablist')).not.toBeInTheDocument();
    await expect.element(fullScreen.getByRole('button', { name: 'Close' })).toHaveFocus();

    await fullScreen.getByRole('button', { name: 'Close' }).click();
    await expect.element(fullScreen).not.toBeInTheDocument();
    await expect.element(tester.rawStage).not.toBeVisible();
    await expect.element(expand).toHaveFocus();
  });

  test('should close the full screen with the Escape key, without letting it through, an open menu first', async () => {
    tester.fixture.componentRef.setInput('raw', {
      type: 'record-list',
      content: [{ pointId: 'point1', timestamp: '2024-01-01T00:00:00.000Z', value: '42' }]
    });
    const escapes: Array<KeyboardEvent> = [];
    tester.fixture.nativeElement.parentElement.addEventListener('keydown', (event: KeyboardEvent) => escapes.push(event));
    const fullScreen = tester.root.getByRole('dialog', { name: 'Test result' });
    await tester.root.getByRole('button', { name: 'Full screen' }).click();
    const modeToggle = tester.rawStage.getByCss('[ngbDropdownToggle]');
    await modeToggle.click();
    await expect.element(tester.rawStage.getByRole('button', { name: 'JSON view' })).toBeVisible();

    const escape = () => modeToggle.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    escape();
    await expect.element(tester.rawStage.getByRole('button', { name: 'JSON view' })).not.toBeInTheDocument();
    await expect.element(fullScreen).toBeVisible();

    escape();
    await expect.element(fullScreen).not.toBeInTheDocument();
    expect(escapes).toEqual([]);
  });

  test('should switch the display mode of a stage', async () => {
    tester.fixture.componentRef.setInput('raw', {
      type: 'record-list',
      content: [{ pointId: 'point1', timestamp: '2024-01-01T00:00:00.000Z', value: '42' }]
    });
    const modeToggle = tester.rawStage.getByRole('button', { name: 'Table view' });
    await expect.element(modeToggle).toBeVisible();

    await modeToggle.click();
    await tester.rawStage.getByRole('button', { name: 'JSON view' }).click();

    await expect.element(tester.rawStage.getByRole('button', { name: 'JSON view' })).toBeVisible();
    await expect.element(tester.rawStage).toMatchTextContent(/"pointId": "point1"/);
  });

  test('should show the actions given by the parent next to the tabs, or alone without transformer', async () => {
    const fixture = TestBed.createComponent(ActionsTestComponent);
    const root = page.elementLocator(fixture.nativeElement);
    const tabs = root.getByRole('tablist', { name: 'Show' });

    await expect.element(root.getByCss('.pipeline-actions').getByRole('button', { name: 'Action' })).toBeVisible();
    await expect.element(tabs).not.toBeInTheDocument();

    fixture.componentInstance.hasTransformer.set(true);
    await expect.element(tabs).toBeVisible();
    await expect.element(root.getByRole('button', { name: 'Action' })).toBeVisible();
  });
});
