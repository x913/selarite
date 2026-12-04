import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/kit/ctx';
import { editorViewCtx, editorViewOptionsCtx } from '@milkdown/kit/core';
import { linkAttr, linkSchema } from '@milkdown/kit/preset/commonmark';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { EditorView } from '@milkdown/kit/prose/view';
import { calloutDetail, calloutKinds, calloutNode, calloutRemark, type CalloutKind } from './callout';
import type { LinkTarget } from './desktop';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';

export type MilkdownHandle = { getEditedMarkdown: () => string | undefined };

type Props = {
  content: string;
  onChange: (content: string) => void;
  linkTargets: LinkTarget[];
  onOpenLink: (target: LinkTarget) => void;
  ref?: Ref<MilkdownHandle>;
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
const internalLink = /^selarite:\/\/(note|task)\/([a-f0-9-]+)$/i;
const pastedInternalMarkdownLink = /^\[((?:\\.|[^\]\\])*)\]\(selarite:\/\/(note|task)\/([a-f0-9-]+)\)$/i;

function parsePastedInternalMarkdownLink(value: string): { label: string; href: string } | null {
  const match = value.trim().match(pastedInternalMarkdownLink);
  if (!match) return null;
  const [, encodedLabel, kind, id] = match;
  const label = encodedLabel.replace(/\\([\\\[\]])/g, '$1');
  return label ? { label, href: `selarite://${kind.toLowerCase()}/${id}` } : null;
}

export default function MilkdownEditor({ content, onChange, linkTargets, onOpenLink, notePath, resolveDrawingPreview, onDraw, ref }: Props) {
  const editorRoot = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Crepe | null>(null);
  const initialDocument = useRef<ProseMirrorNode | null>(null);
  const publishedEdit = useRef(false);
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

  useImperativeHandle(ref, () => ({
    getEditedMarkdown() {
      const editor = editorRef.current;
      const initial = initialDocument.current;
      if (!editor || !initial) return;
      const current = editor.editor.action(ctx => ctx.get(editorViewCtx).state.doc);
      if (publishedEdit.current || !current.eq(initial)) return editor.getMarkdown();
    },
  }), []);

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
      .config(ctx => ctx.update(linkAttr.key, previous => mark => ({
        ...previous(mark),
        // Milkdown strips custom protocols from href. Keep internal links available to the editor.
        'data-selarite-link': internalLink.test(mark.attrs.href) ? mark.attrs.href : null,
      })))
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
    editor.on(listener => listener.markdownUpdated((_ctx, markdown) => {
      if (disposed) return;
      publishedEdit.current = true;
      onChangeRef.current(markdown);
    }));

    const openInternalLink = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[data-selarite-link]') : null;
      const link = anchor?.getAttribute('data-selarite-link')?.match(internalLink);
      if (!link) return;
      event.preventDefault();
      if (!event.metaKey) return;
      event.stopPropagation();
      const [, kind, id] = link;
      const target = linkTargetsRef.current.find(item => item.kind === kind.toLowerCase() && item.id.toLowerCase() === id.toLowerCase());
      if (target) onOpenLinkRef.current(target);
    };
    mount.addEventListener('click', openInternalLink);
    const drawingShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'd') return;
      event.preventDefault();
      editor.editor.action(ctx => beginDrawing(ctx, onDrawRef.current, () => editorRef.current?.getMarkdown()));
    };
    mount.addEventListener('keydown', drawingShortcut);
    const pasteInternalMarkdownLink = (event: ClipboardEvent) => {
      if (!(event.target instanceof Node) || event.clipboardData?.types.includes('text/html')) return;
      const target = event.target;
      const parsed = parsePastedInternalMarkdownLink(event.clipboardData?.getData('text/plain') ?? '');
      if (!parsed) return;
      editor.editor.action(ctx => {
        const view = ctx.get(editorViewCtx);
        if (!view.editable || !view.dom.contains(target)) return;
        if (view.state.selection.$from.parent.type.name === 'code_block') return;
        event.preventDefault();
        const { from, to } = view.state.selection;
        const mark = linkSchema.type(ctx).create({ href: parsed.href, title: null });
        view.dispatch(view.state.tr.insertText(parsed.label, from, to).addMark(from, from + parsed.label.length, mark).scrollIntoView());
        view.focus();
      });
    };
    mount.addEventListener('paste', pasteInternalMarkdownLink, true);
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
      initialDocument.current = view.state.doc;
      publishedEdit.current = false;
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
      mount.removeEventListener('paste', pasteInternalMarkdownLink, true);
      window.removeEventListener('selarite-drawing-saved', refreshDrawing);
      mount.replaceChildren();
      void editor.destroy();
    };
  }, []);

  const query = linkSelection?.query.trim().toLowerCase() ?? '';
  const targets = linkSelection ? linkTargets.filter(target => `${target.title} ${target.path}`.toLowerCase().includes(query)).slice(0, 8) : [];
  const insertLink = (target: LinkTarget) => {
    if (!linkSelection || !editorRef.current) return;
    editorRef.current.editor.action(ctx => {
      const view = ctx.get(editorViewCtx);
      const selection = TextSelection.create(view.state.doc, linkSelection.from, linkSelection.to);
      const mark = linkSchema.type(ctx).create({ href: `selarite://${target.kind}/${target.id}`, title: null });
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

  return <div className="milkdown-editor"><div className="milkdown-mount" ref={editorRoot} />{linkSelection && <div className="note-link-picker" role="dialog" aria-label="Link document"><input autoFocus value={linkSelection.query} onChange={event => setLinkSelection(current => current ? { ...current, query: event.target.value } : current)} placeholder="Search notes and tasks" />{targets.length ? <div className="note-link-results">{targets.map(target => <button key={`${target.kind}/${target.id}`} onMouseDown={event => event.preventDefault()} onClick={() => insertLink(target)}><strong>{target.title}</strong><span>{target.path}</span></button>)}</div> : <span className="note-link-empty">No matching documents</span>}</div>}{calloutPickerOpen && <div className="callout-picker" role="dialog" aria-label="Insert callout">{calloutKinds.map(kind => { const detail = calloutDetail(kind); return <button key={kind} onMouseDown={event => { event.preventDefault(); insertCallout(kind); }}>{detail.emoji} {detail.label}</button>; })}</div>}</div>;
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
  view: EditorView,
  getPos: (() => number | undefined) | boolean,
  notePathRef: { current: string },
  resolvePreviewRef: { current: (drawingId: string) => Promise<string> },
  onDrawRef: { current: (request: DrawingRequest) => void },
) {
  const wrapper = document.createElement('span');
  wrapper.className = 'selarite-drawing-preview';
  wrapper.contentEditable = 'false';
  const image = document.createElement('img');
  const handle = document.createElement('span');
  const popover = document.createElement('span');
  const deleteButton = document.createElement('button');
  const src = String(node.attrs.src ?? '');
  const drawingId = drawingIdForSrc(src, notePathRef.current);
  let currentNode = node;
  let selected = false;
  let resizing = false;
  let resizeStartX = 0;
  let resizeStartWidth = 0;
  let resizeWidth = drawingWidthFromNode(node);
  const isRussian = () => document.documentElement.lang.toLowerCase().startsWith('ru') || document.body.dataset.locale === 'ru' || navigator.language.toLowerCase().startsWith('ru');
  const refreshLabels = () => {
    const label = isRussian() ? 'Удалить изображение' : 'Delete image';
    deleteButton.textContent = label;
    deleteButton.title = label;
    deleteButton.setAttribute('aria-label', label);
    popover.setAttribute('aria-label', label);
  };
  const setSelected = (value: boolean, pointerY?: number) => {
    selected = value;
    wrapper.classList.toggle('is-selected', value);
    popover.hidden = !value;
    handle.hidden = false;
    if (value) {
      const rect = wrapper.getBoundingClientRect();
      const pane = wrapper.closest('.note-pane')?.getBoundingClientRect();
      const gutter = rect.left - (pane?.left ?? 0);
      if (pane && gutter < popover.offsetWidth + 10) wrapper.classList.add('popover-left-edge');
      else wrapper.classList.remove('popover-left-edge');
      if (pointerY !== undefined) popover.style.top = `${Math.max(12, Math.min(rect.height - 12, pointerY - rect.top))}px`;
    }
  };
  const getImagePosition = () => typeof getPos === 'function' ? getPos() : undefined;
  const updateWidth = (width: number) => {
    resizeWidth = width;
    image.style.width = `${width}px`;
    image.style.height = 'auto';
  };
  const deleteEmbed = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const position = getImagePosition();
    if (position === undefined) return;
    view.dispatch(view.state.tr.delete(position, position + currentNode.nodeSize).scrollIntoView());
    view.focus();
  };
  const onResizeStart = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    resizing = true;
    resizeStartX = event.clientX;
    resizeStartWidth = image.getBoundingClientRect().width || resizeWidth || image.clientWidth;
    handle.setPointerCapture(event.pointerId);
    wrapper.classList.add('is-resizing');
  };
  const onResizeMove = (event: PointerEvent) => {
    if (!resizing) return;
    const parentWidth = wrapper.parentElement?.getBoundingClientRect().width ?? Number.POSITIVE_INFINITY;
    updateWidth(Math.max(120, Math.min(parentWidth, resizeStartWidth + event.clientX - resizeStartX)));
  };
  const onResizeEnd = () => {
    if (!resizing) return;
    resizing = false;
    wrapper.classList.remove('is-resizing');
    const position = getImagePosition();
    if (position === undefined || resizeWidth === null || !Number.isFinite(resizeWidth)) return;
    const attr = currentNode.type.name === 'image-block' ? 'caption' : 'title';
    const title = drawingTitleWithWidth(String(currentNode.attrs[attr] ?? ''), Math.round(resizeWidth));
    view.dispatch(view.state.tr.setNodeMarkup(position, undefined, { ...currentNode.attrs, [attr]: title }));
  };
  const dismiss = (event: PointerEvent) => {
    if (selected && !wrapper.contains(event.target as Node)) setSelected(false);
  };
  wrapper.addEventListener('pointerdown', event => {
    if (event.target === handle || handle.contains(event.target as Node)) return;
    if (event.target === deleteButton || deleteButton.contains(event.target as Node)) return;
    setSelected(true, event.clientY);
  });
  document.addEventListener('pointerdown', dismiss);
  deleteButton.addEventListener('click', deleteEmbed);
  handle.addEventListener('pointerdown', onResizeStart);
  handle.addEventListener('pointermove', onResizeMove);
  handle.addEventListener('pointerup', onResizeEnd);
  handle.addEventListener('pointercancel', onResizeEnd);
  popover.className = 'selarite-drawing-popover';
  deleteButton.type = 'button';
  deleteButton.className = 'selarite-drawing-delete';
  popover.append(deleteButton);
  handle.className = 'selarite-drawing-resize-handle';
  wrapper.append(image, handle, popover);
  refreshLabels();
  setSelected(false);
  image.alt = String(node.attrs.alt ?? '');
  image.title = drawingDisplayTitle(drawingTitleForNode(node));
  if (resizeWidth) updateWidth(resizeWidth);
  if (!drawingId) image.src = src;
  if (drawingId) {
    image.dataset.selariteDrawingId = drawingId;
    void resolvePreviewRef.current(drawingId).then(svg => { if (image.isConnected && drawingIdForSrc(src, notePathRef.current) === drawingId) image.src = svgDataUri(svg); }).catch(() => {
      image.alt = 'Drawing unavailable';
      image.title = 'Drawing preview unavailable';
    });
    image.addEventListener('click', event => {
      event.preventDefault();
      setSelected(true);
    });
    image.addEventListener('dblclick', event => {
      event.preventDefault();
      onDrawRef.current({ drawingId, initialScene: null, existing: true, commit: async () => undefined });
    });
    image.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      onDrawRef.current({ drawingId, initialScene: null, existing: true, commit: async () => undefined });
    });
    image.tabIndex = 0;
  }
  return {
    dom: wrapper,
    update: (next: ProseMirrorNode) => {
      if (next.type !== node.type) return false;
      currentNode = next;
      image.alt = String(next.attrs.alt ?? '');
      image.title = drawingDisplayTitle(drawingTitleForNode(next));
      if (next.attrs.src !== node.attrs.src) return false;
      const nextWidth = drawingWidthFromNode(next);
      if (nextWidth !== resizeWidth && !resizing) {
        resizeWidth = nextWidth;
        if (nextWidth) updateWidth(nextWidth);
        else image.style.removeProperty('width');
      }
      refreshLabels();
      return true;
    },
    stopEvent: (event: Event) => wrapper.contains(event.target as Node),
    ignoreMutation: (mutation: MutationRecord | { type: 'selection'; target: Node }) => wrapper.contains(mutation.target as Node),
    destroy: () => {
      document.removeEventListener('pointerdown', dismiss);
    },
  };
}

function drawingWidthFromTitle(title: string): number | null {
  const match = title.match(/(?:^|\s)selarite-width=(\d+)(?:\s|$)/i);
  return match ? Math.max(120, Number(match[1])) : null;
}

function drawingTitleForNode(node: ProseMirrorNode): string {
  return String(node.attrs[node.type.name === 'image-block' ? 'caption' : 'title'] ?? '');
}

function drawingWidthFromNode(node: ProseMirrorNode): number | null {
  return drawingWidthFromTitle(drawingTitleForNode(node));
}

function drawingDisplayTitle(title: string): string {
  return title.replace(/(?:^|\s)selarite-width=\d+/gi, ' ').replace(/\s+/g, ' ').trim();
}

function drawingTitleWithWidth(title: string, width: number): string {
  const clean = title.replace(/(?:^|\s)selarite-width=\d+/gi, ' ').replace(/\s+/g, ' ').trim();
  return `${clean}${clean ? ' ' : ''}selarite-width=${width}`;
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
