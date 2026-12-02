import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Check, ChevronLeft, FolderOpen, FolderPlus, GitFork, X } from 'lucide-react';
import {
  chooseFolder,
  cloneLibrary,
  createLibrary,
  inspectLibrary,
  openLibrary,
  type LibrarySummary,
  type RecentLibrary,
} from './desktop';
import { en } from './i18n/en';

type Screen = 'libraries' | 'create' | 'clone' | 'notice';

type Props = {
  recentLibraries: RecentLibrary[];
  onOpen: (library: LibrarySummary) => void;
};

export default function LibraryChooser({ recentLibraries, onOpen }: Props) {
  const [screen, setScreen] = useState<Screen>('libraries');
  const [notice, setNotice] = useState<string>(en.library.notLibrary);
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isWorking, setIsWorking] = useState(false);

  const resetForm = (next: Screen) => {
    setError(null);
    setScreen(next);
  };

  const selectLocation = async () => {
    try {
      const path = await chooseFolder(en.library.chooseFolder);
      if (path) setLocation(path);
    } catch (selectionError) {
      setError(String(selectionError));
    }
  };

  const openPath = async (path: string) => {
    setError(null);
    setIsWorking(true);
    try {
      const inspection = await inspectLibrary(path);
      if (inspection.kind !== 'valid') {
        setNotice(inspection.kind === 'needsRepair' ? en.library.needsRepair : en.library.notLibrary);
        setScreen('notice');
        return;
      }
      onOpen(await openLibrary(path));
    } catch (openError) {
      setError(String(openError));
    } finally {
      setIsWorking(false);
    }
  };

  const chooseExistingLibrary = async () => {
    try {
      const path = await chooseFolder(en.library.open);
      if (path) await openPath(path);
    } catch (selectionError) {
      setError(String(selectionError));
    }
  };

  const submitCreate = async () => {
    setError(null);
    setIsWorking(true);
    try {
      onOpen(await createLibrary(location, name));
    } catch (createError) {
      setError(String(createError));
    } finally {
      setIsWorking(false);
    }
  };

  const submitClone = async () => {
    setError(null);
    setIsWorking(true);
    try {
      onOpen(await cloneLibrary(repositoryUrl, location, name));
    } catch (cloneError) {
      setError(String(cloneError));
    } finally {
      setIsWorking(false);
    }
  };

  if (screen === 'notice') {
    return (
      <main className="library-chooser notice-screen">
        <p>{notice}</p>
        <Button label={en.library.back} variant="ghost" size="sm" isIconOnly icon={<ChevronLeft size={20} />} onClick={() => resetForm('libraries')} />
      </main>
    );
  }

  if (screen === 'create' || screen === 'clone') {
    const isCreate = screen === 'create';
    const canSubmit = Boolean(location && name.trim() && (isCreate || repositoryUrl.trim()));

    return (
      <main className="library-chooser form-screen">
        <form className="library-form" aria-label={isCreate ? en.library.create : en.library.clone} onSubmit={event => { event.preventDefault(); if (!canSubmit || isWorking) return; void (isCreate ? submitCreate() : submitClone()); }}>
          <header className="form-card-header">
            <h1>{isCreate ? en.library.create : en.library.clone}</h1>
          </header>
          <div className="form-card-content">
            {!isCreate && (
              <label>
                <span>{en.library.repositoryUrl}</span>
                <input value={repositoryUrl} onChange={event => setRepositoryUrl(event.target.value)} autoFocus />
              </label>
            )}
            <label>
              <span>{isCreate ? en.library.name : en.library.folderName}</span>
              <input value={name} onChange={event => setName(event.target.value)} autoFocus={isCreate} />
            </label>
            <label>
              <span>{en.library.location}</span>
              <div className="path-field">
                <input value={location} readOnly />
                <Button label={en.library.chooseFolder} type="button" variant="ghost" size="sm" isIconOnly icon={<FolderOpen size={18} />} onClick={() => void selectLocation()} />
              </div>
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
          </div>
          <footer className="form-actions">
            <button className="form-action-button" type="button" aria-label={en.library.cancel} title={en.library.cancel} onClick={() => resetForm('libraries')}>
              <X size={20} strokeWidth={2} />
            </button>
            <button
              className="form-action-button primary"
              type="submit"
              aria-label={en.library.confirm}
              title={en.library.confirm}
              disabled={!canSubmit || isWorking}
            >
              <Check size={20} strokeWidth={2.25} />
            </button>
          </footer>
        </form>
      </main>
    );
  }

  return (
    <main className="library-chooser list-screen">
      <section className="library-cards" aria-label="Recent libraries">
        {recentLibraries.map(library => (
          <button className="library-card" key={library.path} onClick={() => void openPath(library.path)} disabled={isWorking}>
            <span className="library-card-icon">◇</span>
            <strong>{library.displayName}</strong>
            <span>{library.path}</span>
          </button>
        ))}
      </section>
      {error && <p className="chooser-error" role="alert">{error}</p>}
      <nav className="library-actions" aria-label="Library actions">
        <Button label={en.library.create} variant="ghost" size="sm" isIconOnly icon={<FolderPlus size={22} />} onClick={() => resetForm('create')} />
        <Button label={en.library.open} variant="ghost" size="sm" isIconOnly icon={<FolderOpen size={22} />} onClick={() => void chooseExistingLibrary()} />
        <Button label={en.library.clone} variant="ghost" size="sm" isIconOnly icon={<GitFork size={21} />} onClick={() => resetForm('clone')} />
      </nav>
    </main>
  );
}
