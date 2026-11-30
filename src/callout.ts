import remarkDirective from 'remark-directive';
import { $node, $remark } from '@milkdown/kit/utils';

export const calloutKinds = ['note', 'idea', 'important', 'warning', 'question'] as const;
export type CalloutKind = typeof calloutKinds[number];

const calloutDetails: Record<CalloutKind, { label: string; emoji: string }> = {
  note: { label: 'Note', emoji: '📝' },
  idea: { label: 'Idea', emoji: '💡' },
  important: { label: 'Important', emoji: '✦' },
  warning: { label: 'Warning', emoji: '⚠️' },
  question: { label: 'Question', emoji: '❓' },
};

export const calloutDetail = (kind: CalloutKind) => calloutDetails[kind];

export const normalizeCalloutKind = (value: unknown): CalloutKind =>
  typeof value === 'string' && (calloutKinds as readonly string[]).includes(value.toLowerCase())
    ? value.toLowerCase() as CalloutKind
    : 'note';

// Markdown directives keep callouts portable and separate from ordinary quotes:
// :::callout{type="idea"}
// text
// :::
export const calloutRemark = $remark('selarite-callout-directive', () => remarkDirective);

export const calloutNode = $node('selarite_callout', () => ({
  group: 'block',
  content: 'block+',
  defining: true,
  attrs: {
    kind: { default: 'note' },
  },
  parseDOM: [{
    tag: 'section[data-selarite-callout]',
    getAttrs: (dom) => ({ kind: normalizeCalloutKind((dom as HTMLElement).dataset.callout) }),
  }],
  toDOM: (node) => {
    const kind = normalizeCalloutKind(node.attrs.kind);
    return [
      'section',
      { class: `selarite-callout selarite-callout-${kind}`, 'data-selarite-callout': '', 'data-callout': kind },
      0,
    ];
  },
  parseMarkdown: {
    match: (node) => node.type === 'containerDirective' && node.name === 'callout',
    runner: (state, node, type) => state
      .openNode(type, { kind: normalizeCalloutKind((node as { attributes?: Record<string, unknown> }).attributes?.type) })
      .next(node.children)
      .closeNode(),
  },
  toMarkdown: {
    match: (node) => node.type.name === 'selarite_callout',
    runner: (state, node) => state
      .openNode('containerDirective', undefined, { name: 'callout', attributes: { type: normalizeCalloutKind(node.attrs.kind) } })
      .next(node.content)
      .closeNode(),
  },
}));
