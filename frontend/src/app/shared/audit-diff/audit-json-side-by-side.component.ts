import { afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, viewChild } from '@angular/core';

import type { MergeView } from '@codemirror/merge';

import { loadCodeMirror, loadCodeMirrorMerge, loadOnDemand } from '../code-mirror/code-mirror.loader';

function toPrettyJson(state: Record<string, unknown> | null): string {
  return JSON.stringify(state ?? {}, null, 2);
}

/**
 * Displays the previous and new state of an audited entity as two full JSON panes side by side,
 * with differences between them highlighted.
 */
@Component({
  selector: 'oi-audit-json-side-by-side',
  templateUrl: './audit-json-side-by-side.component.html',
  styleUrl: './audit-json-side-by-side.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditJsonSideBySideComponent {
  readonly previousState = input.required<Record<string, unknown> | null>();
  readonly newState = input.required<Record<string, unknown> | null>();

  private readonly editorContainer = viewChild.required<ElementRef<HTMLDivElement>>('editor');
  /** The merge view is created once CodeMirror is loaded */
  private readonly codeMirror = loadOnDemand(loadCodeMirror, loadCodeMirrorMerge);
  private mergeView: MergeView | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.mergeView?.destroy());

    afterRenderEffect(() => {
      const codeMirror = this.codeMirror();
      if (!codeMirror) {
        return;
      }
      const [{ basicSetup, EditorView, json, oibusEditorTheme }, { MergeView }] = codeMirror;
      const container = this.editorContainer().nativeElement;
      const originalText = toPrettyJson(this.previousState());
      const newText = toPrettyJson(this.newState());

      this.mergeView?.destroy();
      this.mergeView = new MergeView({
        a: { doc: originalText, extensions: [basicSetup, oibusEditorTheme, EditorView.editable.of(false), json()] },
        b: { doc: newText, extensions: [basicSetup, oibusEditorTheme, EditorView.editable.of(false), json()] },
        gutter: true,
        parent: container
      });
    });
  }
}
