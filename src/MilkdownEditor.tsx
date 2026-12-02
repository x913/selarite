import { useEffect, useRef, useState } from 'react';
import { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/kit/ctx';
import { editorViewCtx, editorViewOptionsCtx } from '@milkdown/kit/core';
import { linkSchema } from '@milkdown/kit/preset/commonmark';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { EditorView } from '@milkdown/kit/prose/view';
import { calloutDetail, calloutKinds, calloutNode, calloutRemark, type CalloutKind } from './callout';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';

export type LinkTarget = { id: string; path: string; title: string };

type Props = {
  content: string;
  onChange: (content: string) => void;
  linkTargets: LinkTarget[];
  onOpenLink: (id: string) => void;
  notePath: string;
  resolveDrawingPreview: (drawingId: string) => Promise<string>;
  onDraw: (request: DrawingRequest) => void;
};

export type DrawingRequest = {
  drawingId: string;
  initialScene: string | null;
  existing?: boolean;
  commit: (src: string) => string | undefined | Promise<string | undefined>;
};

const noteLinkIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M10.6 13.4a4 4 0 0 0 5.66 0l2.12-2.12a4 4 0 0 0-5.66-5.66l-1.21 1.2 1.42 1.42 1.2-1.2a2 2 0 1 1 2.83 2.82l-2.12 2.12a2 2 0 0 1-2.83 0l-1.06 1.06Zm2.83-2.83-1.42-1.42-4.24 4.24a4 4 0 1 0 5.66 5.66l1.21-1.2-1.42-1.42-1.2 1.2a2 2 0 1 1-2.83-2.82l4.24-4.24Z"/></svg>';
const calloutIcon = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2Zm7 3.5a1 1 0 0 0-1 1v4a1 1 0 1 0 2 0v-4a1 1 0 0 0-1-1Zm0 8a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Z"/></svg>';
const calloutMenuIcon = (emoji: string) => `<span style="font-size:18px;line-height:1">${emoji}</span>`;
const drawingIcon = '<svg data-selarite-drawing-icon="true" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="m4 17 4-4 3 3 5-6 4 5v3H4v-1Zm1-9h14v2H5V8Zm0 12h14v2H5v-2Z"/></svg>';

export default function MilkdownEditor({ content, onChange, linkTargets, onOpenLink, notePath, resolveDrawingPreview, onDraw }: Props) {
  const editorRoot = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Crepe | null>(null);
  const onChangeRef = useRef(onChange);
  const linkTargetsRef = useRef(linkTargets);
  const onOpenLinkRef = useRef(onOpenLink);
  const onDrawRef = useRef(onDraw);
  const notePathRef = useRef(notePath);
  const resolveDrawingPreviewRef = useRef(resolveDrawingPreview);
  const [linkSelection, setLinkSelection] = useState<{ from: number; to: number; query: string } | null>(null);
  const [calloutPickerOpen, setCalloutPickerOpen] = useState(false);
  onChangeRef.current = onChange;
  linkTargetsRef.current = linkTargets;
  onOpenLinkRef.current = onOpenLink;
  onDrawRef.current = onDraw;
  notePathRef.current = notePath;
  resolveDrawingPreviewRef.current = resolveDrawingPreview;

  useEffect(() => {
    if (!editorRoot.current) return;
    let disposed = false;
    const mount = editorRoot.current;
    // Milkdown owns this element. Clear a stale editor before creating a new
    // instance instead of letting multiple ProseMirror roots accumulate.
    mount.replaceChildren();

    const editor = new Crepe({
      root: mount,
      defaultValue: content,
      features: {
        [Crepe.Feature.TopBar]: true,
      },
      featureConfigs: {
        [Crepe.Feature.TopBar]: {
          buildTopBar: builder => {
            builder.getGroup('insert').addItem('note-link', {
              icon: noteLinkIcon,
              active: () => false,
              onRun: ctx => {
                const view = ctx.get(editorViewCtx);
                const { from, to } = view.state.selection;
                const query = view.state.doc.textBetween(from, to, ' ').trim();
                if (query) setLinkSelection({ from, to, query });
              },
            });
            builder.getGroup('insert').addItem('callout', {
              icon: calloutIcon,
              active: () => false,
              onRun: () => setCalloutPickerOpen(value => !value),
            });
            builder.getGroup('insert').addItem('drawing', {
              icon: drawingIcon,
              active: () => false,
              onRun: ctx => beginDrawing(ctx, onDrawRef.current, () => editorRef.current?.getMarkdown()),
            });
          },
        },
        [Crepe.Feature.BlockEdit]: {
          buildMenu: builder => {
            const callouts = builder.addGroup('callouts', 'Callouts');
            calloutKinds.forEach(kind => {
              const detail = calloutDetail(kind);
              callouts.addItem(`callout-${kind}`, {
                label: detail.label,
                icon: calloutMenuIcon(detail.emoji),
                onRun: ctx => insertCalloutIntoEditor(ctx, kind),
              });
            });
            const diagrams = builder.addGroup('drawings', 'Drawings');
            diagrams.addItem('drawing', { label: 'Draw on canvas', icon: drawingIcon, onRun: ctx => beginDrawing(ctx, onDrawRef.current, () => editorRef.current?.getMarkdown()) });
          },
        },
      },
    });
    editor.editor
      .config(ctx => ctx.update(editorViewOptionsCtx, previous => ({
        ...previous,
        attributes: {
          ...(typeof previous.attributes === 'object' ? previous.attributes : {}),
          spellcheck: 'true',
        },
      })))
      // $remark is a tuple: installing only `.plugin` omits its options
      // context, so the transformer cannot resolve `selarite-callout-directive`.
      .use(calloutRemark)
      .use(calloutNode);
    editor.on(listener => listener.markdownUpdated((_ctx, markdown) => onChangeRef.current(markdown)));

    const openInternalLink = (event: MouseEvent) => {
      if (!event.metaKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      const href = anchor?.getAttribute('href');
      const id = href?.match(/^selarite:\/\/note\/([a-f0-9-]+)$/i)?.[1];
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenLinkRef.current(id);
    };
    mount.addEventListener('click', openInternalLink);
    const drawingShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'd') return;
      event.preventDefault();
      editor.editor.action(ctx => beginDrawing(ctx, onDrawRef.current, () => editorRef.current?.getMarkdown()));
    };
    mount.addEventListener('keydown', drawingShortcut);

    const refreshDrawing = (event: Event) => {
      const detail = (event as CustomEvent<{ drawingId: string; svg: string }>).detail;
      if (!detail) return;
      mount.querySelectorAll<HTMLImageElement>(`img[data-selarite-drawing-id="${detail.drawingId}"]`).forEach(image => {
        const bytes = new TextEncoder().encode(detail.svg);
        let binary = '';
        bytes.forEach(byte => { binary += String.fromCharCode(byte); });
        image.src = `data:image/svg+xml;base64,${btoa(binary)}`;
      });
    };
    window.addEventListener('selarite-drawing-saved', refreshDrawing);
    void editor.create().then(() => {
      if (disposed) {
        void editor.destroy();
        return;
      }
      editorRef.current = editor;
      const view = editor.editor.action(ctx => ctx.get(editorViewCtx));
      const originalNodeViews = view.props.nodeViews ?? {};
      const wrappedNodeViews = { ...originalNodeViews };
      (['image', 'image-block'] as const).forEach(name => {
        const original = originalNodeViews[name];
        if (!original) return;
        wrappedNodeViews[name] = (node, innerView, getPos, decorations, innerDecorations) => drawingIdForSrc(String(node.attrs.src ?? ''), notePathRef.current)
          ? drawingImageNodeView(node, innerView, getPos, notePathRef, resolveDrawingPreviewRef, onDrawRef)
          : original(node, innerView, getPos, decorations, innerDecorations);
      });
      view.setProps({ nodeViews: wrappedNodeViews });
      const drawingButton = mount.querySelector<HTMLButtonElement>('.top-bar-item:has([data-selarite-drawing-icon="true"])');
      if (drawingButton) {
        drawingButton.title = 'Draw on canvas (⌘⇧D)';
        drawingButton.setAttribute('aria-label', 'Draw on canvas (Command Shift D)');
      }
    });

    return () => {
      disposed = true;
      if (editorRef.current === editor) editorRef.current = null;
      mount.removeEventListener('click', openInternalLink);
      mount.removeEventListener('keydown', drawingShortcut);
      window.removeEventListener('selarite-drawing-saved', refreshDrawing);
      mount.replaceChildren();
      void editor.destroy();
    };
  }, []);

  const targets = linkSelection ? linkTargets.filter(target => target.title.toLowerCase().includes(linkSelection.query.toLowerCase())).slice(0, 8) : [];
  const insertNoteLink = (target: LinkTarget) => {
    if (!linkSelection || !editorRef.current) return;
    editorRef.current.editor.action(ctx => {
      const view = ctx.get(editorViewCtx);
      const selection = TextSelection.create(view.state.doc, linkSelection.from, linkSelection.to);
      const mark = linkSchema.type(ctx).create({ href: `selarite://note/${target.id}`, title: null });
      view.dispatch(view.state.tr.setSelection(selection).addMark(linkSelection.from, linkSelection.to, mark).scrollIntoView());
      view.focus();
    });
    setLinkSelection(null);
  };

  const insertCallout = (kind: CalloutKind) => {
    if (!editorRef.current) return;
    editorRef.current.editor.action(ctx => insertCalloutIntoEditor(ctx, kind));
    setCalloutPickerOpen(false);
  };

  return <div className="milkdown-editor"><div className="milkdown-mount" ref={editorRoot} />{linkSelection && <div className="note-link-picker" role="dialog" aria-label="Link note"><input autoFocus value={linkSelection.query} onChange={event => setLinkSelection(current => current ? { ...current, query: event.target.value } : current)} placeholder="Search notes" />{targets.length ? <div className="note-link-results">{targets.map(target => <button key={target.id} onMouseDown={event => { event.preventDefault(); insertNoteLink(target); }}><strong>{target.title}</strong><span>{target.path}</span></button>)}</div> : <span className="note-link-empty">No matching notes</span>}</div>}{calloutPickerOpen && <div className="callout-picker" role="dialog" aria-label="Insert callout">{calloutKinds.map(kind => { const detail = calloutDetail(kind); return <button key={kind} onMouseDown={event => { event.preventDefault(); insertCallout(kind); }}>{detail.emoji} {detail.label}</button>; })}</div>}</div>;
}

function drawingIdForSrc(src: string, notePath: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith('//')) return null;
  const appResolved = src.match(/^\/assets\/diagrams\/([a-f0-9-]+)\.svg$/i);
  if (appResolved) return appResolved[1];
  const parts = [...notePath.split('/').slice(0, -1), ...src.split('/')];
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!normalized.length) return null;
      normalized.pop();
    }
    else normalized.push(part);
  }
  const match = normalized.join('/').match(/^assets\/diagrams\/([a-f0-9-]+)\.svg$/i);
  return match?.[1] ?? null;
}

function svgDataUri(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function drawingImageNodeView(
  node: ProseMirrorNode,
  _view: EditorView,
  _getPos: (() => number | undefined) | boolean,
  notePathRef: { current: string },
  resolvePreviewRef: { current: (drawingId: string) => Promise<string> },
  onDrawRef: { current: (request: DrawingRequest) => void },
) {
  const image = document.createElement('img');
  const src = String(node.attrs.src ?? '');
  const drawingId = drawingIdForSrc(src, notePathRef.current);
  image.alt = String(node.attrs.alt ?? '');
  image.title = String(node.attrs.title ?? '');
  if (!drawingId) image.src = src;
  if (drawingId) {
    image.dataset.selariteDrawingId = drawingId;
    void resolvePreviewRef.current(drawingId).then(svg => { if (image.isConnected && drawingIdForSrc(src, notePathRef.current) === drawingId) image.src = svgDataUri(svg); }).catch(() => {
      image.alt = 'Drawing unavailable';
      image.title = 'Drawing preview unavailable';
    });
    image.addEventListener('click', event => {
      event.preventDefault();
      onDrawRef.current({ drawingId, initialScene: null, existing: true, commit: async () => undefined });
    });
  }
  return {
    dom: image,
    update: (next: ProseMirrorNode) => {
      if (next.type !== node.type) return false;
      image.alt = String(next.attrs.alt ?? '');
      image.title = String(next.attrs.title ?? '');
      if (next.attrs.src !== node.attrs.src) return false;
      return true;
    },
  };
}

function beginDrawing(ctx: Ctx, onDraw: (request: DrawingRequest) => void, getMarkdown: () => string | undefined) {
  const view = ctx.get(editorViewCtx);
  const drawingId = crypto.randomUUID();
  const bookmark = view.state.selection.from;
  onDraw({
    drawingId,
    initialScene: null,
    commit: src => {
      let alreadyInserted = false;
      view.state.doc.descendants(node => {
        if (node.type.name === 'image' && node.attrs.src === src) alreadyInserted = true;
      });
      if (alreadyInserted) return getMarkdown();
      const image = view.state.schema.nodes.image?.create({ src, alt: 'Drawing', title: '' });
      if (!image) return;
      const selection = TextSelection.near(view.state.doc.resolve(Math.min(bookmark, view.state.doc.content.size)));
      const current = view.state.tr.setSelection(selection).replaceSelectionWith(image);
      view.dispatch(current.scrollIntoView());
      view.focus();
      return getMarkdown();
    },
  });
}

function insertCalloutIntoEditor(ctx: Ctx, kind: CalloutKind) {
  const view = ctx.get(editorViewCtx);
  const { schema, tr } = view.state;
  const paragraph = schema.nodes.paragraph.createAndFill();
  const callout = calloutNode.type(ctx).createAndFill({ kind }, paragraph ? [paragraph] : undefined);
  if (!callout) return;
  const insertAt = view.state.selection.from;
  const next = tr.replaceSelectionWith(callout);
  const textPosition = Math.min(insertAt + 2, next.doc.content.size);
  view.dispatch(next.setSelection(TextSelection.near(next.doc.resolve(textPosition))).scrollIntoView());
  view.focus();
}
