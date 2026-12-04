import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, GitBranch, GitCommitHorizontal } from 'lucide-react';
import { commitLibraryChanges, pushLibrary, setLibraryRemote, type GitOverview } from './desktop';

type Props = {
  libraryPath: string;
  git: GitOverview | null;
  beforeCommit: () => Promise<void>;
  onRefresh: (next?: GitOverview) => Promise<void>;
  onError: (error: unknown) => void;
};

function filename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export default function LibraryGitPanel({ libraryPath, git, beforeCommit, onRefresh, onError }: Props) {
  const [tab, setTab] = useState<'changes' | 'history'>('changes');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [remoteDraft, setRemoteDraft] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const operation = useRef(false);
  const selectAll = useRef<HTMLInputElement>(null);
  const changes = git?.changes ?? [];
  const selected = changes.filter(change => !excluded.has(change.path));
  const count = selected.length;
  const allSelected = changes.length > 0 && count === changes.length;
  const partialSelection = count > 0 && !allSelected;
  const suggested = count === 1 ? `Update ${filename(selected[0].path)}`
    : count > 0 ? `Update ${count} library files` : '';
  const hasConflict = changes.some(change => change.status === 'U');
  const canCommit = !!git?.branch && !!count && !hasConflict;
  const canPush = !!(git?.remote && git.branch && git.commits.length && (git.ahead > 0 || !git.hasUpstream));
  const pushStatus = !git?.remote ? 'Configure origin to push'
    : !git.branch ? 'Check out a branch to push'
    : !git.commits.length ? 'No commits yet'
    : git.behind ? `Branch is behind origin by ${git.behind}`
    : git.ahead ? `${git.ahead} ${git.ahead === 1 ? 'commit' : 'commits'} to push`
    : git.hasUpstream ? 'Up to date' : 'Ready for first push';

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = partialSelection;
  }, [partialSelection, tab]);

  async function perform(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setWorking(true);
    try {
      await action();
    } catch (error) {
      onError(error);
      await onRefresh().catch(onError);
    } finally {
      operation.current = false;
      setWorking(false);
    }
  }

  function toggleFile(path: string) {
    setExcluded(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return <div className="git-settings-content" aria-busy={working}>
    <section className="git-repo-summary">
      <div className="git-repo-heading">
        <span><GitBranch size={15} aria-hidden="true" /><strong>{git?.branch || (git ? 'Detached HEAD' : '—')}</strong></span>
        <button
          type="button"
          className="git-edit-remote"
          aria-expanded={remoteDraft !== null}
          onClick={() => setRemoteDraft(remoteDraft === null ? git?.remote ?? '' : null)}
          disabled={working || !git}
        >Edit remote</button>
      </div>
      {remoteDraft !== null ? <form className="git-remote-form" onSubmit={event => {
        event.preventDefault();
        if (!remoteDraft.trim()) return;
        void perform(async () => {
          const next = await setLibraryRemote(libraryPath, remoteDraft);
          setRemoteDraft(null);
          await onRefresh(next);
        });
      }}>
        <label>Remote URL<input value={remoteDraft} onChange={event => setRemoteDraft(event.target.value)} autoFocus spellCheck={false} disabled={working} /></label>
        <div>
          <button type="button" onClick={() => setRemoteDraft(null)} disabled={working}>Cancel</button>
          <button type="submit" className="primary-action" disabled={working || !remoteDraft.trim()}>Save</button>
        </div>
      </form> : <div className="git-remote-display">
        <span>origin</span><code>{git?.remote || 'Not configured'}</code>
      </div>}
    </section>
    <div className="git-tabs panel-tabs" aria-label="Git views">
      <button type="button" className={tab === 'changes' ? 'selected' : ''} aria-pressed={tab === 'changes'} onClick={() => setTab('changes')}>Changes{changes.length > 0 && ` ${changes.length}`}</button>
      <button type="button" className={tab === 'history' ? 'selected' : ''} aria-pressed={tab === 'history'} onClick={() => setTab('history')}>History</button>
    </div>
    <div className="git-view">
      <div className={tab === 'changes' ? 'git-changes-body' : 'history'} role={tab === 'history' ? 'region' : undefined} aria-label={tab === 'history' ? 'Commit history' : undefined} tabIndex={tab === 'history' ? 0 : undefined}>
        {tab === 'changes' ? changes.length ? <>
          <div className="git-select-row">
            <label><input ref={selectAll} type="checkbox" checked={allSelected} disabled={working}
              onChange={() => setExcluded(allSelected ? new Set(changes.map(change => change.path)) : new Set())} /> Select all</label>
            <span aria-live="polite">{count} of {changes.length} selected</span>
          </div>
          <div className="git-file-list" role="region" aria-label="Changed files" tabIndex={0}>
            {changes.map(change => {
              const parent = change.path.slice(0, Math.max(0, change.path.lastIndexOf('/')));
              return <label className="git-file-row" key={change.path}>
                <input type="checkbox" checked={!excluded.has(change.path)} disabled={working} onChange={() => toggleFile(change.path)} />
                <span className="git-file-name">
                  <strong>{filename(change.path)}</strong>
                  {change.oldPath ? <small>{change.oldPath} → {change.path}</small> : parent && <small>{parent}</small>}
                </span>
                <b>{change.status}</b>
              </label>;
            })}
          </div>
        </> : <div className="empty-state"><Check size={22} aria-hidden="true" /><strong>{git ? 'No changes to commit' : 'Checking Git status…'}</strong></div>
          : git?.commits.length ? git.commits.map(item => <article className="commit" key={item.id}>
            <strong>{item.summary}</strong><span><code>{item.id}</code> · <time dateTime={item.authoredAt}>{new Date(item.authoredAt).toLocaleString()}</time></span>
          </article>) : <div className="empty-state"><GitBranch size={22} aria-hidden="true" /><strong>No commits yet</strong></div>}
      </div>
      <div className="git-actions">
        {tab === 'changes' && changes.length > 0 && <>
          <label className="commit-field">
            Commit message
            <textarea value={message ?? suggested} placeholder={suggested || 'Commit message'} disabled={working}
              onChange={event => setMessage(event.target.value)} />
          </label>
          {hasConflict && <span role="status">Resolve conflicts in Git before committing.</span>}
          <button type="button" className="primary-action git-commit-action" disabled={working || !canCommit}
            onClick={() => { void perform(async () => {
              await beforeCommit();
              const result = await commitLibraryChanges(libraryPath, {
                paths: selected.map(change => change.path),
                message: message?.trim() || suggested,
              });
              setMessage(null);
              await onRefresh(result.overview);
            }); }}>
            <GitCommitHorizontal size={15} aria-hidden="true" />{count ? `Commit ${count} ${count === 1 ? 'file' : 'files'}` : 'Commit'}
          </button>
        </>}
        <PushFooter pushStatus={pushStatus} remote={git?.remote ?? undefined} branch={git?.branch ?? undefined} working={working} canPush={canPush} onPush={() => {
          void perform(async () => { await onRefresh((await pushLibrary(libraryPath)).overview); });
        }} />
      </div>
    </div>
  </div>;
}

function PushFooter({ pushStatus, remote, branch, working, canPush, onPush }: {
  pushStatus: string;
  remote?: string;
  branch?: string;
  working: boolean;
  canPush: boolean;
  onPush: () => void;
}) {
  return <footer className="git-push-footer">
    <div>
      <strong aria-live="polite">{pushStatus}</strong>
      {remote && branch && <small>origin / {branch}</small>}
    </div>
    <button type="button" disabled={working || !canPush} onClick={onPush}><ArrowUp size={15} aria-hidden="true" />Push</button>
  </footer>;
}
