import { useCallback, useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Brain, Check, MoreHorizontal, Play, Plus, Trash2, X } from 'lucide-react';
import {
  createFlashcard,
  deleteFlashcard,
  getDueFlashcards,
  getFlashcards,
  reviewFlashcard,
  updateFlashcard,
  type DueFlashcard,
  type Flashcard,
  type FlashcardCollection,
  type FlashcardRating,
} from './desktop';

export type ReviewScope = { kind: 'note' | 'folder'; path: string; label: string };

type CardDraft = { card: Flashcard | null; question: string; answer: string; revision: number };
type DeleteTarget = { card: Flashcard; revision: number };

const isDue = (card: Flashcard) => !card.dueAt || Number.isNaN(Date.parse(card.dueAt)) || Date.parse(card.dueAt) <= Date.now();

function CardEditor({ draft, working, onCancel, onSave }: { draft: CardDraft; working: boolean; onCancel: () => void; onSave: (question: string, answer: string) => void }) {
  const [question, setQuestion] = useState(draft.question);
  const [answer, setAnswer] = useState(draft.answer);
  return <div className="flashcard-backdrop" role="presentation"><form className="flashcard-editor" role="dialog" aria-label={draft.card ? 'Edit flashcard' : 'New flashcard'} onSubmit={event => { event.preventDefault(); onSave(question, answer); }}>
    <header><strong>{draft.card ? 'Edit flashcard' : 'New flashcard'}</strong><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    <div className="flashcard-editor-fields">
      <label><span>Question</span><textarea autoFocus value={question} onChange={event => setQuestion(event.target.value)} /></label>
      <label><span>Answer</span><textarea value={answer} onChange={event => setAnswer(event.target.value)} /></label>
    </div>
    <footer><Button label="Cancel editing" tooltip="Cancel" variant="secondary" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /><Button label="Save flashcard" tooltip="Save" variant="primary" size="sm" type="submit" isIconOnly icon={<Check size={17} />} isDisabled={working || !question.trim() || !answer.trim()} /></footer>
  </form></div>;
}

function DeleteCardDialog({ target, working, onCancel, onDelete }: { target: DeleteTarget; working: boolean; onCancel: () => void; onDelete: () => void }) {
  return <div className="flashcard-backdrop" role="presentation"><section className="flashcard-delete" role="dialog" aria-label="Delete flashcard">
    <header><strong>Delete flashcard</strong><Button label="Close" variant="ghost" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /></header>
    <p>Delete “{target.card.question}”?</p>
    <footer><Button label="Cancel deletion" tooltip="Cancel" variant="secondary" size="sm" isIconOnly icon={<X size={17} />} onClick={onCancel} /><Button label="Delete flashcard" tooltip="Delete" variant="primary" size="sm" isIconOnly icon={<Trash2 size={17} />} onClick={onDelete} isDisabled={working} /></footer>
  </section></div>;
}

export function FlashcardsPanel({ libraryPath, notePath, onStudy, onError }: { libraryPath: string; notePath: string; onStudy: () => void; onError: (message: string) => void }) {
  const [collection, setCollection] = useState<FlashcardCollection | null>(null);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [menuCardId, setMenuCardId] = useState<string | null>(null);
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
  }, [load, onError]);

  if (!collection) return <div className="empty-state"><strong>Loading flashcards…</strong></div>;
  const dueCount = collection.cards.filter(isDue).length;
  const save = async (question: string, answer: string) => {
    if (!draft) return;
    setWorking(true);
    try {
      const next = draft.card
        ? await updateFlashcard(libraryPath, notePath, draft.card.id, question, answer, draft.revision)
        : await createFlashcard(libraryPath, notePath, question, answer, draft.revision);
      setCollection(next);
      setDraft(null);
    } catch (reason) {
      onError(String(reason));
      await load().catch(() => undefined);
    } finally { setWorking(false); }
  };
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
  const edit = (card: Flashcard) => { setMenuCardId(null); setDraft({ card, question: card.question, answer: card.answer, revision: collection.revision }); };
  return <>
    <div className="flashcards-panel">
      <header className="flashcards-heading"><div><strong>{collection.cards.length} {collection.cards.length === 1 ? 'card' : 'cards'}</strong>{dueCount > 0 && <span>{dueCount} due</span>}</div><span><Button label="Add flashcard" tooltip="Add flashcard" variant="ghost" size="sm" isIconOnly icon={<Plus size={17} />} onClick={() => setDraft({ card: null, question: '', answer: '', revision: collection.revision })} /><Button label="Start review" tooltip="Start review" variant="primary" size="sm" isIconOnly icon={<Play size={17} />} onClick={onStudy} isDisabled={!dueCount} /></span></header>
      {collection.cards.length ? <div className="flashcard-list">{collection.cards.map(card => <article className="flashcard-row" key={card.id}>
        <button className="flashcard-preview" onClick={() => edit(card)}><strong>{card.question}</strong><span>{card.answer}</span></button>
        <div className="flashcard-row-menu"><button aria-label={`Actions for ${card.question}`} onClick={() => setMenuCardId(current => current === card.id ? null : card.id)}><MoreHorizontal size={17} /></button>{menuCardId === card.id && <div><button onClick={() => edit(card)}>Edit</button><button onClick={() => { setMenuCardId(null); setDeleteTarget({ card, revision: collection.revision }); }}>Delete</button></div>}</div>
      </article>)}</div> : <div className="empty-state"><Brain size={26} /><strong>No flashcards yet</strong><Button label="Add flashcard" variant="secondary" size="sm" onClick={() => setDraft({ card: null, question: '', answer: '', revision: collection.revision })} /></div>}
    </div>
    {draft && <CardEditor draft={draft} working={working} onCancel={() => setDraft(null)} onSave={(question, answer) => void save(question, answer)} />}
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
