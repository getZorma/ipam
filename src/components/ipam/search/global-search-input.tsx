'use client';

import { Search } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { IpText } from '@/components/common/ip-text';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import type { SearchHit, SearchResultDto } from '@/server/contracts/search';
import { HIT_ICONS } from './search-results';

const SUGGESTIONS = 8;
const DEBOUNCE_MS = 250;

/**
 * Globales Suchfeld der Kopfzeile: Vorschläge über `GET /api/v1/search` (gleiche Rechte und
 * Sichtbarkeit wie die Suchseite), Enter ohne Auswahl öffnet `/search?q=…`. Taste `/` fokussiert.
 */
export function GlobalSearchInput({ searchPath = '/search' }: { searchPath?: string }) {
  const t = useTranslations('search');
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  // Vorschläge gehören zu genau einem Suchbegriff; veraltete werden nicht angezeigt.
  const [suggestions, setSuggestions] = useState<{ term: string; hits: SearchHit[] }>({
    term: '',
    hits: [],
  });
  const term = q.trim();
  const hits = term.length >= 2 && suggestions.term === term ? suggestions.hits : [];
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, select, [contenteditable=true]');
      if (event.key === '/' && !typing) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/v1/search?${new URLSearchParams({ q: term, limit: String(SUGGESTIONS) })}`,
          { signal: controller.signal, headers: { accept: 'application/json' } },
        );
        const body = response.ok ? ((await response.json()) as SearchResultDto) : null;
        setSuggestions({ term, hits: body?.hits ?? [] });
        setActive(-1);
      } catch {
        // abgebrochen oder offline – Vorschläge entfallen, Enter funktioniert weiter
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const submit = () => {
    if (!term) return;
    const hit = hits[active];
    go(hit ? hit.href : `${searchPath}?${new URLSearchParams({ q: term })}`);
  };
  const showList = open && hits.length > 0;

  return (
    <form
      role="search"
      className="relative w-full max-w-md"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={inputRef}
        type="search"
        name="q"
        value={q}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        placeholder={t('placeholder')}
        aria-label={t('label')}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        className="pr-8 pl-8"
        onChange={(event) => {
          setQ(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
          if (!showList) return;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((i) => (i + 1) % hits.length);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((i) => (i <= 0 ? hits.length - 1 : i - 1));
          }
        }}
        data-testid="global-search-input"
      />
      <Kbd
        className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 sm:inline-flex"
        title={t('shortcut')}
      >
        /
      </Kbd>
      {showList ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('title')}
          className="absolute z-50 mt-1 w-full overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-md"
        >
          {hits.map((hit, index) => {
            const Icon = HIT_ICONS[hit.type];
            return (
              <li
                key={`${hit.type}-${hit.id}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                className={cn(
                  'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
                  index === active ? 'bg-muted' : 'hover:bg-muted',
                )}
                onMouseDown={(event) => {
                  event.preventDefault();
                  go(hit.href);
                }}
                onMouseEnter={() => setActive(index)}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {['address', 'network', 'container'].includes(hit.type) ? (
                    <IpText>{hit.label}</IpText>
                  ) : (
                    hit.label
                  )}
                  {hit.sublabel ? (
                    <span className="ml-2 text-xs text-muted-foreground">{hit.sublabel}</span>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">{t(`type.${hit.type}`)}</span>
              </li>
            );
          })}
          <li
            role="option"
            aria-selected={false}
            className="cursor-pointer border-t px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
            onMouseDown={(event) => {
              event.preventDefault();
              go(`${searchPath}?${new URLSearchParams({ q: term })}`);
            }}
          >
            {t('showAll')}
          </li>
        </ul>
      ) : null}
    </form>
  );
}
