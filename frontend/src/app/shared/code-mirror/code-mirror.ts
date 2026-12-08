/**
 * The CodeMirror core, loaded on demand by `loadCodeMirror()` (see code-mirror.loader.ts): never import it statically.
 */
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export { json } from '@codemirror/lang-json';
export { Compartment, EditorState, type Extension } from '@codemirror/state';
export { EditorView } from '@codemirror/view';
export { basicSetup } from 'codemirror';

/**
 * The colors of the editors, read from the design tokens: they follow the theme of the page (light or dark) without being
 * configured again. Replaces the default highlighting of `basicSetup`, which is only a fallback.
 */
export const oibusEditorTheme: Extension = [
  EditorView.theme({
    '&': { color: 'var(--oib-color-ink-900)', backgroundColor: 'var(--oib-color-surface)' },
    '.cm-content': { caretColor: 'var(--oib-color-ink-900)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--oib-color-ink-900)' },
    '.cm-gutters': {
      backgroundColor: 'var(--oib-color-surface-sunken)',
      color: 'var(--oib-color-ink-500)',
      borderRight: '1px solid var(--oib-color-border)'
    },
    '.cm-activeLine': { backgroundColor: 'var(--oib-color-code-active-line)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--oib-color-surface-hover)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'var(--oib-color-code-selection)'
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--oib-color-code-selection)' },
    '.cm-tooltip, .cm-panels': {
      backgroundColor: 'var(--oib-color-surface)',
      color: 'var(--oib-color-ink-900)',
      border: '1px solid var(--oib-color-border)'
    }
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: 'var(--oib-color-code-keyword)' },
      { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--oib-color-code-string)' },
      { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--oib-color-code-literal)' },
      { tag: [tags.propertyName, tags.attributeName, tags.definition(tags.variableName)], color: 'var(--oib-color-code-property)' },
      { tag: [tags.comment, tags.meta], color: 'var(--oib-color-ink-500)', fontStyle: 'italic' },
      { tag: [tags.operator, tags.punctuation, tags.bracket], color: 'var(--oib-color-ink-700)' },
      { tag: tags.invalid, color: 'var(--oib-color-danger-ink)' }
    ])
  )
];
