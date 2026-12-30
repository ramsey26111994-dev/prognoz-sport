"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Ev } from "@/lib/types";
import { fmtDay, fmtTime, pct, plural } from "@/lib/format";
import { searchEvents } from "@/lib/search";
import { useData } from "./data";
import { IconArrow, IconChevron, IconSearch, IconX } from "./icons";
import { Logo } from "./ui";

const QUICK_SEARCHES = ["Северсталь", "Локомотив", "Ак Барс"];

function SearchResult({
  event,
  active,
  onActive,
  onSelect,
}: {
  event: Ev;
  active: boolean;
  onActive: () => void;
  onSelect: () => void;
}) {
  const live = event.state === "in";
  return (
    <Link
      id={`site-search-option-${event.key}`}
      href={`/match/${encodeURIComponent(event.key)}`}
      prefetch={false}
      onClick={onSelect}
      onMouseEnter={onActive}
      onFocus={onActive}
      className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 transition-colors ${
        active ? "bg-raise" : "hover:bg-raise/70"
      }`}
    >
      <span className="flex shrink-0 -space-x-2">
        <Logo src={event.homeLogo} abbr={event.homeAbbr} size={27} />
        <Logo src={event.awayLogo} abbr={event.awayAbbr} size={27} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-semibold text-fg">
          {event.home} <span className="font-normal text-mut2">—</span> {event.away}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] text-mut2">
          {event.league} · {live ? "LIVE" : `${fmtDay(event.ts)} · ${fmtTime(event.ts)}`}
        </span>
      </span>
      {event.pred && (
        <span className="tnum shrink-0 rounded-lg bg-sky/10 px-1.5 py-1 text-[10.5px] font-bold text-sky">
          {pct(event.pred.p)}
        </span>
      )}
      <IconChevron size={13} className="shrink-0 text-mut2" />
    </Link>
  );
}

export function SiteSearch({ className = "" }: { className?: string }) {
  const router = useRouter();
  const { snap } = useData();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => searchEvents(snap.events, query), [snap.events, query]);
  const visible = matches.slice(0, 6);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const goToSearch = (value: string) => {
    const q = value.trim();
    setQuery(q);
    setOpen(false);
    setActive(-1);
    router.push(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    goToSearch(query);
  };

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <div className="search-frost relative rounded-xl">
        <form role="search" onSubmit={submit} className="relative">
          <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            name="q"
            value={query}
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            placeholder="Поиск"
            aria-label="Поиск по командам и событиям"
            aria-expanded={open}
            aria-controls="site-search-panel"
            aria-activedescendant={active >= 0 && visible[active] ? `site-search-option-${visible[active].key}` : undefined}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(-1);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
                if (!visible.length) return;
                setActive((current) => {
                  if (event.key === "ArrowDown") return current < 0 ? 0 : (current + 1) % visible.length;
                  return current <= 0 ? visible.length - 1 : current - 1;
                });
              } else if (event.key === "Escape") {
                setOpen(false);
                setActive(-1);
                inputRef.current?.blur();
              } else if (event.key === "Enter" && open && visible[active]) {
                event.preventDefault();
                setOpen(false);
                router.push(`/match/${encodeURIComponent(visible[active].key)}`);
              }
            }}
            className="h-10 w-full rounded-[11px] border border-sky/25 bg-panel2/95 pl-9 pr-9 text-[12px] font-medium text-fg shadow-sm outline-none transition placeholder:text-sky/65 hover:border-sky/50 focus:border-sky focus:bg-panel2 focus:ring-2 focus:ring-sky/25 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => {
                setQuery("");
                setActive(-1);
                setOpen(true);
                inputRef.current?.focus();
              }}
              className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-mut2 transition hover:bg-raise hover:text-fg"
            >
              <IconX size={14} />
            </button>
          )}
        </form>
      </div>

      {open && (
        <div
          id="site-search-panel"
          aria-label="Подсказки поиска"
          className="absolute right-0 top-[calc(100%+10px)] z-50 w-[min(88vw,420px)] overflow-hidden rounded-2xl border border-line2 bg-panel2/95 shadow-2xl shadow-black/40 backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-mut2">Поиск по событиям</span>
            <span className="text-[10.5px] text-mut2">
              {query.trim() ? `${matches.length} ${plural(matches.length, "матч", "матча", "матчей")}` : "Команда или лига"}
            </span>
          </div>

          {!query.trim() ? (
            <div className="p-3">
              <p className="text-[12px] font-semibold text-fg">Найдите свой матч</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-mut2">Введите название команды — покажем все её события на сайте.</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {QUICK_SEARCHES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => goToSearch(item)}
                    className="inline-flex items-center gap-1 rounded-full border border-line bg-panel px-2.5 py-1.5 text-[11px] font-semibold text-mut transition hover:border-lime/40 hover:text-fg"
                  >
                    {item}
                    <IconArrow size={12} />
                  </button>
                ))}
              </div>
            </div>
          ) : visible.length ? (
            <div className="max-h-[min(430px,65dvh)] overflow-y-auto p-1.5">
              {visible.map((event, index) => (
                <SearchResult
                  key={event.key}
                  event={event}
                  active={active === index}
                  onActive={() => setActive(index)}
                  onSelect={() => {
                    setOpen(false);
                    setActive(-1);
                  }}
                />
              ))}
            </div>
          ) : (
            <div className="px-4 py-6 text-center">
              <span className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-raise text-mut2">
                <IconSearch size={17} />
              </span>
              <p className="mt-2.5 text-[12.5px] font-semibold text-fg">Ничего не найдено</p>
              <p className="mt-1 text-[11px] leading-relaxed text-mut2">Проверьте название команды или попробуйте ввести его часть.</p>
            </div>
          )}

          {query.trim() && matches.length > 0 && (
            <Link
              href={`/search?q=${encodeURIComponent(query.trim())}`}
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 border-t border-line px-3 py-2.5 text-[11.5px] font-semibold text-lime transition hover:bg-lime/5"
            >
              <span>Все результаты</span>
              <span className="text-mut2">{matches.length} {plural(matches.length, "событие", "события", "событий")}</span>
              <IconArrow size={13} className="ml-auto" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
