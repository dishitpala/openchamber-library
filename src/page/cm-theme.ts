// CodeMirror theme from the host's colours, so the editor matches the OpenChamber theme.
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const v = (name: string, fallback: string) => `var(--oc-syntax-${name}, ${fallback})`;

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.moduleKeyword, t.controlKeyword, t.operatorKeyword], color: v('keyword', 'var(--primary)') },
  { tag: [t.string, t.special(t.string), t.regexp], color: v('string', '#a8c98a') },
  { tag: [t.number, t.bool, t.null, t.atom], color: v('number', '#d4a03a') },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: v('function', '#7aa7e8') },
  { tag: [t.typeName, t.className, t.tagName], color: v('type', '#c99be0') },
  { tag: [t.attributeName, t.propertyName], color: v('function', '#7aa7e8') },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: v('comment', 'var(--muted)'), fontStyle: 'italic' },
  { tag: [t.variableName, t.attributeValue], color: v('variable', 'var(--fg)') },
  { tag: [t.operator, t.punctuation, t.bracket, t.angleBracket, t.separator], color: v('operator', 'var(--muted)') },
  { tag: t.heading, fontWeight: '700', color: v('keyword', 'var(--primary)') },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.link, color: v('function', '#7aa7e8'), textDecoration: 'underline' },
  { tag: t.invalid, color: 'var(--err)' },
]);

const base = EditorView.theme({
  '&': { color: 'var(--fg)', backgroundColor: 'var(--bg)' },
  '.cm-content': { caretColor: 'var(--primary)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--primary)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'color-mix(in srgb, var(--primary) 24%, transparent) !important' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--subtle)', border: 'none', borderRight: '1px solid var(--border)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--fg) 4%, transparent)' },
  '.cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--primary) 20%, transparent)', outline: 'none' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warn) 30%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--raised)', color: 'var(--fg)' },
  '.cm-tooltip': { backgroundColor: 'var(--raised)', border: '1px solid var(--border)' },
});

export const hostEditorTheme = (dark: boolean) => [EditorView.theme({}, { dark }), base, syntaxHighlighting(highlight)];
