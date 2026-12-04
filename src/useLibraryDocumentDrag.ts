import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

const dragThreshold = 5;
const expandDelay = 600;
const scrollEdge = 40;

export function useLibraryDocumentDrag(
  onMove: (sourcePath: string, destinationFolder: string) => void,
  onExpand: (folder: string) => void,
) {
  const [dragSource, setDragSource] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const gesture = useRef<AbortController | null>(null);
  const suppressClick = useRef<AbortController | null>(null);
  const handlers = useRef({ onMove, onExpand });
  handlers.current = { onMove, onExpand };

  useEffect(() => () => {
    gesture.current?.abort();
    suppressClick.current?.abort();
  }, []);

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !event.isPrimary || event.ctrlKey || event.metaKey || event.pointerType === 'touch' || gesture.current) return;
    const sidebar = event.currentTarget;
    const source = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tree-document]') : null;
    const sourcePath = source?.dataset.treeDocument;
    if (!source || !sourcePath) return;
    const { pointerId, clientX: startX, clientY: startY } = event;
    const parent = sourcePath.slice(0, Math.max(0, sourcePath.lastIndexOf('/')));
    const listeners = new AbortController();
    const { signal } = listeners;
    gesture.current = listeners;
    let dragging = false;
    let x = startX;
    let y = startY;
    let frame = 0;
    let expand = 0;
    let highlighted: string | null = null;

    const folderAtPointer = (): string | null => {
      const folder = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-tree-folder]');
      const path = folder?.dataset.treeFolder;
      return folder && sidebar.contains(folder) && path !== undefined && path !== parent ? path : null;
    };

    const updateTarget = () => {
      const folder = folderAtPointer();
      if (folder === highlighted) return;
      window.clearTimeout(expand);
      highlighted = folder;
      setDropTarget(folder);
      if (folder) {
        expand = window.setTimeout(() => handlers.current.onExpand(folder), expandDelay);
      }
    };

    const trackPointer = () => {
      if (!sidebar.isConnected || !source.isConnected) { stopDrag(); return; }
      const rect = sidebar.getBoundingClientRect();
      if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) {
        const distance = Math.min(y - rect.top, rect.bottom - y);
        if (distance < scrollEdge) {
          const direction = y < (rect.top + rect.bottom) / 2 ? -1 : 1;
          sidebar.scrollTop += direction * Math.ceil((scrollEdge - distance) / 4);
        }
      }
      updateTarget();
      frame = window.requestAnimationFrame(trackPointer);
    };

    signal.addEventListener('abort', () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(expand);
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId);
    });
    function stopDrag() {
      listeners.abort();
      gesture.current = null;
      setDragSource(null);
      setDropTarget(null);
    }

    const preventDragClick = () => {
      // Pointer capture can send a click back to the source after a drop.
      suppressClick.current?.abort();
      const clickListeners = new AbortController();
      suppressClick.current = clickListeners;
      const clickOptions = { capture: true, signal: clickListeners.signal };
      window.addEventListener('click', click => {
        if (!click.detail) return;
        click.preventDefault();
        click.stopPropagation();
        clickListeners.abort();
      }, clickOptions);
      window.addEventListener('pointerdown', () => clickListeners.abort(), clickOptions);
    };

    window.addEventListener('pointermove', move => {
      if (move.pointerId !== pointerId) return;
      if (!(move.buttons & 1)) { stopDrag(); return; }
      x = move.clientX;
      y = move.clientY;
      if (!dragging && Math.hypot(x - startX, y - startY) >= dragThreshold) {
        dragging = true;
        preventDragClick();
        source.setPointerCapture(pointerId);
        setDragSource(sourcePath);
        frame = window.requestAnimationFrame(trackPointer);
      }
      if (dragging) move.preventDefault();
    }, { signal, passive: false });
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== pointerId) return;
      x = up.clientX;
      y = up.clientY;
      const folder = dragging && up.button === 0 ? folderAtPointer() : null;
      stopDrag();
      if (folder !== null) handlers.current.onMove(sourcePath, folder);
    }, { signal });
    window.addEventListener('pointercancel', cancel => {
      if (cancel.pointerId === pointerId) stopDrag();
    }, { signal });
    source.addEventListener('lostpointercapture', stopDrag, { signal });
    window.addEventListener('blur', stopDrag, { signal });
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return;
      if (dragging) {
        key.preventDefault();
        key.stopPropagation();
      }
      stopDrag();
    }, { signal, capture: true });
  }

  return { dragSource, dropTarget, startDrag };
}
