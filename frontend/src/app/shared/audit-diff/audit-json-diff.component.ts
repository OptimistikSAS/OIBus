import { afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, viewChild } from '@angular/core';

import type { EditorView } from '@codemirror/view';

import { loadCodeMirror, loadCodeMirrorMerge, loadOnDemand } from '../code-mirror/code-mirror.loader';

function toPrettyJson(state: Record<string, unknown> | null): string {
  return JSON.stringify(state ?? {}, null, 2);
}

/**
 * Displays a git-style unified diff between the previous and new state of an audited entity.
 * `previousState` is `null` for a CREATE action (renders fully green), `newState` is `null` for
 * a DELETE action (renders fully red).
 */
@Component({
  selector: 'oi-audit-json-diff',
  templateUrl: './audit-json-diff.component.html',
  styleUrl: './audit-json-diff.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditJsonDiffComponent {
  readonly previousState = input.required<Record<string, unknown> | null>();
  readonly newState = input.required<Record<string, unknown> | null>();

  private readonly editorContainer = viewChild.required<ElementRef<HTMLDivElement>>('editor');
  /** The editor is created once CodeMirror is loaded */
  private readonly codeMirror = loadOnDemand(loadCodeMirror, loadCodeMirrorMerge);
  private editorView: EditorView | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.editorView?.destroy());

    afterRenderEffect(() => {
      const codeMirror = this.codeMirror();
      if (!codeMirror) {
        return;
      }
      const [{ basicSetup, EditorState, EditorView, json, oibusEditorTheme }, { unifiedMergeView }] = codeMirror;
      const container = this.editorContainer().nativeElement;
      const originalText = toPrettyJson(this.previousState());
      const newText = toPrettyJson(this.newState());

      this.editorView?.destroy();
      this.editorView = new EditorView({
        state: EditorState.create({
          doc: newText,
          extensions: [
            basicSetup,
            oibusEditorTheme,
            EditorView.editable.of(false),
            json(),
            unifiedMergeView({ original: originalText, mergeControls: false, gutter: true })
          ]
        }),
        parent: container
      });
    });
  }
}
