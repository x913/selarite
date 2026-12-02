import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { searchLibraryEntries, type LibrarySearchResult } from './desktop';

type Props = {
  libraryPath: string;
  locale: 'ru' | 'en';
  onOpen: (result: LibrarySearchResult) => void;
};

const searchKindLabel = (kind: LibrarySearchResult['kind'], locale: Props['locale']) => {
  const labels = locale === 'ru'
    ? { note: 'Заметка', task: 'Задача', section: 'Фаза', item: 'Пункт' }
    : { note: 'Note', task: 'Task', section: 'Section', item: 'Item' };
  return labels[kind];
};

export default function LibrarySearch({ libraryPath, locale, onOpen }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LibrarySearchResult[]>([]);
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const placeholder = locale === 'ru' ? 'Поиск в библиотеке' : 'Search library';

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    const request = ++requestRef.current;
    if (!trimmed) {
      setResults([]);
      setWorking(false);
      setSearchError(null);
      setOpen(false);
      return;
    }
    setResults([]);
    setActiveIndex(0);
    setSearchError(null);
    setWorking(true);
    setOpen(true);
    const timer = window.setTimeout(() => {
      void searchLibraryEntries(libraryPath, trimmed).then(next => {
        if (request !== requestRef.current) return;
        setResults(next);
        setActiveIndex(0);
      }).catch(reason => {
        if (request !== requestRef.current) return;
        setResults([]);
        setSearchError(String(reason));
      }).finally(() => {
        if (request === requestRef.current) setWorking(false);
      });
    }, 140);
    return () => window.clearTimeout(timer);
  }, [libraryPath, query]);

  useEffect(() => {
    if (!open || !results[activeIndex]) return;
    document.getElementById(`${listId}-result-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, listId, open, results]);

  const select = (result: LibrarySearchResult) => {
    setOpen(false);
    setQuery('');
    onOpen(result);
  };
  const activeResult = results[activeIndex];
  const activeResultId = activeResult ? `${listId}-result-${activeIndex}` : undefined;

  return <div
    className="library-search-wrap"
    ref={rootRef}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
  >
    <label className="library-search" title={locale === 'ru' ? 'По названию, tag:тег, pid:RC1-001' : 'By title, tag:tag, pid:RC1-001'}>
      <Search size={15} aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={activeResultId}
        onFocus={() => { if (query.trim()) setOpen(true); }}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            inputRef.current?.blur();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex(index => Math.min(index + 1, Math.max(0, results.length - 1)));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex(index => Math.max(0, index - 1));
          } else if (event.key === 'Enter' && open && !working && activeResult) {
            event.preventDefault();
            select(activeResult);
          }
        }}
      />
    </label>
    {open && <div id={listId} className="library-search-popover" role="listbox" aria-label={placeholder}>
      {working && <span className="library-search-status">{locale === 'ru' ? 'Поиск…' : 'Searching…'}</span>}
      {!working && searchError && <span className="library-search-status library-search-error">{locale === 'ru' ? 'Ошибка поиска' : 'Search failed'}</span>}
      {!working && !searchError && results.map((result, index) => {
        const key = `${result.kind}:${result.path}:${result.sectionId ?? ''}:${result.itemId ?? ''}`;
        return <button
          key={key}
          id={`${listId}-result-${index}`}
          className={index === activeIndex ? 'active' : ''}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={index === activeIndex}
          title={`${result.title} · ${result.path}`}
          onMouseEnter={() => setActiveIndex(index)}
          onClick={() => select(result)}
        >
          <span className="library-search-result-title"><strong>{result.title}</strong>{result.code && <code>{result.code}</code>}</span>
          <span className="library-search-result-meta">{searchKindLabel(result.kind, locale)} · {result.kind === 'item' && result.sectionTitle ? `${result.sectionTitle} · ` : ''}{result.path}</span>
        </button>;
      })}
      {!working && !searchError && query.trim() && !results.length && <span className="library-search-status">{locale === 'ru' ? 'Ничего не найдено' : 'No matches'}</span>}
    </div>}
  </div>;
}
