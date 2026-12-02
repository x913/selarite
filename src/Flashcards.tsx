import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Brain, Check, ChevronDown, MoreHorizontal, Play, Plus, Trash2, Undo2, X } from 'lucide-react';
import {
  deleteFlashcard,
  getDueFlashcards,
  getFlashcards,
  reviewFlashcard,
  type DueFlashcard,
  type Flashcard,
  type FlashcardCollection,
  type FlashcardRating,
} from './desktop';

export type ReviewScope = { kind: 'note' | 'folder'; path: string; label: string };

export type FlashcardDraft = { notePath: string; card: Flashcard | null; question: string; answer: string; revision: number };
type DeleteTarget = { card: Flashcard; revision: number };
type FlashcardGroupKey = 'due' | 'today' | 'tomorrow' | 'later';
type FlashcardGroup = { key: FlashcardGroupKey; label: string; cards: Flashcard[] };

const isDue = (card: Flashcard, now: number) => !card.dueAt || Number.isNaN(Date.parse(card.dueAt)) || Date.parse(card.dueAt) <= now;

function dayBoundary(timestamp: number, offset: number) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date.getTime();
}

function groupFlashcards(cards: Flashcard[], now: number): FlashcardGroup[] {
  const tomorrow = dayBoundary(now, 1);
  const later = dayBoundary(now, 2);
  const groups: FlashcardGroup[] = [
    { key: 'due', label: 'Due now', cards: [] },
    { key: 'today', label: 'Later today', cards: [] },
    { key: 'tomorrow', label: 'Tomorrow', cards: [] },
    { key: 'later', label: 'Later', cards: [] },
  ];
  for (const card of cards) {
    const dueAt = card.dueAt ? Date.parse(card.dueAt) : Number.NaN;
    const group = Number.isNaN(dueAt) || dueAt <= now ? groups[0] : dueAt < tomorrow ? groups[1] : dueAt < later ? groups[2] : groups[3];
    group.cards.push(card);
  }
  for (const group of groups) {
    group.cards.sort((left, right) => (left.dueAt ? Date.parse(left.dueAt) : 0) - (right.dueAt ? Date.parse(right.dueAt) : 0));
  }
  return groups.filter(group => group.cards.length > 0);
}

function formatDueTime(card: Flashcard, now: number) {
  if (!card.dueAt) return 'New';
  const dueAt = Date.parse(card.dueAt);
  if (Number.isNaN(dueAt) || dueAt <= now) return 'Due now';
  const minutes = Math.max(1, Math.ceil((dueAt - now) / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  if (dueAt < dayBoundary(now, 1)) return `in ${Math.ceil(minutes / 60)} hr`;
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(dueAt);
  if (dueAt < dayBoundary(now, 2)) return `Tomorrow, ${time}`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(dueAt);
}

export const isFlashcardDraftDirty = (draft: FlashcardDraft) => draft.card
  ? draft.question !== draft.card.question || draft.answer !== draft.card.answer
  : Boolean(draft.question.trim() || draft.answer.trim());

export function FlashcardEditorDock({ draft, working, confirmNavigation, onChange, onSave, onClose, onDiscard, onKeepEditing }: { draft: FlashcardDraft; working: boolean; confirmNavigation: boolean; onChange: (draft: FlashcardDraft) => void; onSave: () => void; onClose: () => void; onDiscard: () => void; onKeepEditing: () => void }) {
  const valid = Boolean(draft.question.trim() && draft.answer.trim());
  return <form className="flashcard-editor-dock" aria-label={draft.card ? 'Edit flashcard' : 'New flashcard'} onSubmit={event => { event.preventDefault(); onSave(); }}>
    <header><strong>{draft.card ? 'Edit flashcard' : 'New flashcard'}</strong><span><Button label="Close flashcard editor" tooltip="Close" type="button" variant="secondary" size="sm" isIconOnly icon={<X size={17} />} onClick={onClose} /><Button label="Save flashcard" tooltip="Save" variant="primary" size="sm" type="submit" isIconOnly icon={<Check size={17} />} isDisabled={working || !valid} /></span></header>
    <div className="flashcard-editor-fields">
      <label><span>Question</span><textarea autoFocus value={draft.question} onChange={event => onChange({ ...draft, question: event.target.value })} /></label>
      <label><span>Answer</span><textarea value={draft.answer} onChange={event => onChange({ ...draft, answer: event.target.value })} /></label>
    </div>
    {confirmNavigation && <footer><strong>Save changes to this flashcard?</strong><span><Button label="Keep editing" tooltip="Keep editing" type="button" variant="secondary" size="sm" isIconOnly icon={<Undo2 size={17} />} onClick={onKeepEditing} /><Button label="Discard changes and continue" tooltip="Discard changes" type="button" variant="secondary" size="sm" isIconOnly icon={<Trash2 size={17} />} onClick={onDiscard} /><Button label="Save changes and continue" tooltip="Save changes" type="button" variant="primary" size="sm" isIconOnly icon={<Check size={17} />} onClick={onSave} isDisabled={working || !valid} /></span></footer>}
  </form>;
}

function DeleteCardDialog({ target, working, onCancel, onDelete }: { target: DeleteTarget; working: boolean; onCancel: () => void; onDelete: () => void }) {
  const submitRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!working) submitRef.current?.focus(); }, [working]);
  return <div className="flashcard-backdrop" role="presentation"><form className="flashcard-delete" role="dialog" aria-label="Delete flashcard" onSubmit={event => { event.preventDefault(); if (!working) onDelete(); }}>
    <header><strong>Delete flashcard</strong><Button label="Close" type="button" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    <p>Delete “{target.card.question}”?</p>
    <footer><Button ref={submitRef} label="Delete flashcard" tooltip="Delete" variant="primary" size="sm" type="submit" isIconOnly icon={<Trash2 size={17} />} isDisabled={working} /></footer>
  </form></div>;
}

export function FlashcardsPanel({ libraryPath, notePath, refreshVersion, onEdit, onStudy, onError }: { libraryPath: string; notePath: string; refreshVersion: number; onEdit: (draft: FlashcardDraft) => void; onStudy: () => void; onError: (message: string) => void }) {
  const [collection, setCollection] = useState<FlashcardCollection | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [menuCardId, setMenuCardId] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<FlashcardGroupKey>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [working, setWorking] = useState(false);
  const load = useCallback(async () => {
    const next = await getFlashcards(libraryPath, notePath);
    setCollection(current => current?.revision === next.revision ? current : next);
    return next;
  }, [libraryPath, notePath]);

  useEffect(() => {
    let cancelled = false;
    setCollection(null);
    void load().catch(reason => { if (!cancelled) onError(String(reason)); });
    const timer = window.setInterval(() => { void load().catch(() => undefined); }, 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [load, onError, refreshVersion]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!collection) return <div className="empty-state"><strong>Loading flashcards…</strong></div>;
  const dueCount = collection.cards.filter(card => isDue(card, now)).length;
  const groups = groupFlashcards(collection.cards, now);
  const remove = async () => {
    if (!deleteTarget) return;
    setWorking(true);
    try {
      setCollection(await deleteFlashcard(libraryPath, notePath, deleteTarget.card.id, deleteTarget.revision));
      setDeleteTarget(null);
    } catch (reason) {
      onError(String(reason));
      await load().catch(() => undefined);
    } finally { setWorking(false); }
  };
  const edit = (card: Flashcard) => { setMenuCardId(null); onEdit({ notePath, card, question: card.question, answer: card.answer, revision: collection.revision }); };
  const toggleGroup = (key: FlashcardGroupKey) => setCollapsedGroups(current => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  return <>
    <div className="flashcards-panel">
      <header className="flashcards-heading"><span><Button label="Add flashcard" tooltip="Add flashcard" variant="primary" size="sm" isIconOnly icon={<Plus size={17} />} onClick={() => onEdit({ notePath, card: null, question: '', answer: '', revision: collection.revision })} />{collection.cards.length > 0 && <Button label="Start review" tooltip="Start review" variant="primary" size="sm" isIconOnly icon={<Play size={17} />} onClick={onStudy} isDisabled={!dueCount} />}</span></header>
      {collection.cards.length ? <div className="flashcard-groups">{groups.map(group => {
        const collapsed = collapsedGroups.has(group.key);
        return <section className="flashcard-group" key={group.key}>
          <button className="flashcard-group-heading" aria-expanded={!collapsed} onClick={() => toggleGroup(group.key)}><span><ChevronDown className={collapsed ? 'collapsed' : ''} size={15} />{group.label}{collapsed && <span className="flashcard-group-count">{group.cards.length}</span>}</span></button>
          {!collapsed && <div className="flashcard-list">{group.cards.map(card => <article className="flashcard-row" key={card.id}>
            <button className="flashcard-preview" onClick={() => edit(card)}><strong>{card.question}</strong><span>{card.answer}</span><small>{formatDueTime(card, now)}</small></button>
            <div className="flashcard-row-menu"><button aria-label={`Actions for ${card.question}`} onClick={() => setMenuCardId(current => current === card.id ? null : card.id)}><MoreHorizontal size={17} /></button>{menuCardId === card.id && <div><button onClick={() => edit(card)}>Edit</button><button onClick={() => { setMenuCardId(null); setDeleteTarget({ card, revision: collection.revision }); }}>Delete</button></div>}</div>
          </article>)}</div>}
        </section>;
      })}</div> : <div className="empty-state"><Brain size={26} /><strong>No flashcards yet</strong></div>}
    </div>
    {deleteTarget && <DeleteCardDialog target={deleteTarget} working={working} onCancel={() => setDeleteTarget(null)} onDelete={() => void remove()} />}
  </>;
}

const ratingLabels: Array<{ value: FlashcardRating; label: string }> = [
  { value: 'again', label: 'Again' },
  { value: 'hard', label: 'Hard' },
  { value: 'good', label: 'Good' },
  { value: 'easy', label: 'Easy' },
];

export function ReviewSession({ libraryPath, scope, onClose, onError }: { libraryPath: string; scope: ReviewScope; onClose: () => void; onError: (message: string) => void }) {
  const [remaining, setRemaining] = useState<DueFlashcard[] | null>(null);
  const [reviewed, setReviewed] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [working, setWorking] = useState(false);
  const [repeated, setRepeated] = useState<Set<string>>(() => new Set());
  const load = useCallback(async () => setRemaining(await getDueFlashcards(libraryPath, scope.kind, scope.path)), [libraryPath, scope.kind, scope.path]);
  useEffect(() => { void load().catch(reason => onError(String(reason))); }, [load, onError]);
  const current = remaining?.[0];
  const total = reviewed + (remaining?.length ?? 0);
  const rate = async (rating: FlashcardRating) => {
    if (!current || working) return;
    setWorking(true);
    try {
      const collection = await reviewFlashcard(libraryPath, current.notePath, current.card.id, rating, current.collectionRevision);
      const reviewedCard = collection.cards.find(card => card.id === current.card.id);
      const next = remaining.slice(1).map(item => item.notePath === current.notePath ? { ...item, collectionRevision: collection.revision } : item);
      if (rating === 'again' && reviewedCard && !repeated.has(current.card.id)) {
        next.push({ ...current, card: reviewedCard, collectionRevision: collection.revision });
        setRepeated(value => new Set(value).add(current.card.id));
      }
      setRemaining(next);
      setReviewed(value => value + 1);
      setShowAnswer(false);
    } catch (reason) {
      onError(String(reason));
      await load().catch(() => undefined);
      setShowAnswer(false);
    } finally { setWorking(false); }
  };
  return <div className="flashcard-backdrop review-backdrop" role="presentation"><section className="review-dialog" role="dialog" aria-label={`Review ${scope.label}`}>
    <header><div><strong>{scope.label}</strong>{remaining && remaining.length > 0 && <span>{reviewed + 1} of {total}</span>}</div><Button label="Close review" variant="ghost" size="sm" isIconOnly icon={<X size={18} />} onClick={onClose} /></header>
    {remaining === null ? <div className="review-status">Loading cards…</div> : !current ? <div className="review-complete"><Brain size={34} /><strong>{reviewed ? 'Review complete' : 'Nothing to review'}</strong>{reviewed > 0 && <span>{reviewed} answers recorded</span>}<Button label="Close" variant="primary" size="sm" onClick={onClose} /></div> : <>
      <div className="review-card"><span>{current.noteTitle}</span><h1>{current.card.question}</h1>{showAnswer && <div className="review-answer">{current.card.answer}</div>}</div>
      <footer>{showAnswer ? <div className="review-ratings">{ratingLabels.map(rating => <button className={rating.value} disabled={working} key={rating.value} onClick={() => void rate(rating.value)}>{rating.label}</button>)}</div> : <Button label="Show answer" variant="primary" size="sm" onClick={() => setShowAnswer(true)} />}</footer>
    </>}
  </section></div>;
}
