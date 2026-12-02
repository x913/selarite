import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import {
  Excalidraw,
  exportToSvg,
  restore,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { ImportedDataState } from '@excalidraw/excalidraw/data/types';
import '@excalidraw/excalidraw/index.css';
import './drawing-canvas.css';

export type DrawingCanvasProps = {
  initialScene: string | null;
  onSave: (scene: string, svg: string) => Promise<void>;
  onCancel: () => void;
};

const emptyScene = (): ExcalidrawInitialDataState => ({
  elements: [],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
});

function decodeScene(scene: string | null): ExcalidrawInitialDataState {
  if (!scene?.trim()) return emptyScene();
  try {
    const parsed = JSON.parse(scene) as ImportedDataState;
    if (!Array.isArray(parsed.elements) || !parsed.appState || typeof parsed.appState !== 'object') {
      throw new Error('The saved drawing is not a valid Excalidraw scene.');
    }
    return restore({ elements: parsed.elements, appState: parsed.appState, files: parsed.files ?? {} }, null, null);
  } catch (error) {
    throw new Error(`Could not open this drawing: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export default function DrawingCanvas({ initialScene, onSave, onCancel }: DrawingCanvasProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const saveInFlightRef = useRef(false);
  const sceneValidRef = useRef(true);
  const latestRef = useRef<{ elements: readonly ExcalidrawElement[]; appState: AppState; files: BinaryFiles } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const initialData = useCallback(() => {
    try {
      setLoadError(null);
      sceneValidRef.current = true;
      return decodeScene(initialScene);
    } catch (error) {
      sceneValidRef.current = false;
      setLoadError(error instanceof Error ? error.message : String(error));
      return emptyScene();
    }
  }, [initialScene]);

  const save = useCallback(async () => {
    if (saveInFlightRef.current || !apiRef.current || !sceneValidRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const { elements, appState, files } = latestRef.current ?? {
        elements: apiRef.current.getSceneElements(),
        appState: apiRef.current.getAppState(),
        files: apiRef.current.getFiles(),
      };
      const scene = serializeAsJSON(elements, appState, files, 'local');
      const svg = await exportToSvg({
        elements: elements.filter((element) => !element.isDeleted),
        appState: { ...appState, exportBackground: true, exportEmbedScene: false },
        files,
      });
      await onSave(scene, new XMLSerializer().serializeToString(svg));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }, [onSave]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [save]);

  return (
    <main className="drawing-canvas" aria-label="Drawing editor">
      <div className="drawing-canvas-topbar">
        <div className="drawing-canvas-actions">
        <button type="button" className="drawing-canvas-icon-button" onClick={() => void save()} disabled={saving || Boolean(loadError)} aria-label={saving ? 'Saving drawing' : loadError ? 'Cannot save invalid drawing' : 'Save drawing'} title={saving ? 'Saving…' : loadError ? 'Cannot save invalid drawing' : 'Save drawing'}>
          <Check size={18} strokeWidth={2.2} />
        </button>
        <button type="button" className="drawing-canvas-icon-button" onClick={() => { if (!saveInFlightRef.current) onCancel(); }} disabled={saving} aria-label="Cancel and close drawing editor" title={saving ? 'Finish saving before closing' : 'Cancel'}>
          <X size={18} strokeWidth={2.2} />
        </button>
        </div>
      </div>
      <div className="drawing-canvas-editor">
        <Excalidraw
        initialData={initialData}
        excalidrawAPI={(api) => {
          apiRef.current = api;
          requestAnimationFrame(() => api.scrollToContent());
        }}
        onChange={(elements, appState, files) => {
          latestRef.current = { elements, appState, files };
        }}
        renderTopRightUI={() => null}
        />
      </div>
      {(loadError || saveError) && <div className="drawing-canvas-error" role="alert">{loadError ?? saveError}</div>}
    </main>
  );
}
