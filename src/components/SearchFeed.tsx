"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { plural } from "@/lib/format";
import { searchEvents } from "@/lib/search";
import { useData } from "./data";
import { IconArrow, IconSearch, IconX } from "./icons";
import { MatchRow } from "./MatchRow";

const QUICK_SEARCHES = ["Северсталь", "Локомотив", "Ак Барс", "Торпедо"];

export function SearchFeed({ initialQuery }: { initialQuery: string }) {
  const router = useRouter();
  const { snap } = useData();
  const [draft, setDraft] = useState(initialQuery);
  const query = draft.trim();
  const results = useMemo(() => searchEvents(snap.events, query), [snap.events, query]);

  const goToSearch = (value: string) => {
    const q = value.trim();
    setDraft(q);
    router.push(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    goToSearch(draft);
  };

  return (
    <div>
      <section className="mb-4 overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-panel via-panel to-lime/[0.045] p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-lime/25 bg-lime/10 text-lime">
            <IconSearch size={20} />
          </span>
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-lime">Поиск по сайту</p>
            <h1 className="mt-0.5 break-words text-[19px] font-extrabold leading-tight text-fg">
              {query ? `«${query}»` : "Команда, лига или матч"}
            </h1>
            <p className="mt-1 text-[11.5px] leading-relaxed text-mut2">
              Найдём события, в которых есть название команды или турнира.
            </p>
          </div>
        </div>

        <form role="search" onSubmit={submit} className="mt-4 flex gap-2">
          <div className="relative min-w-0 flex-1">
            <IconSearch size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mut2" />
            <input
              type="search"
              value={draft}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="search"
              placeholder="Например, Северсталь"
              aria-label="Введите команду, лигу или матч"
              onChange={(event) => setDraft(event.target.value)}
              className="h-11 w-full rounded-xl border border-line2 bg-panel2 pl-10 pr-9 text-[13px] text-fg outline-none transition placeholder:text-mut2 focus:border-lime/60 focus:ring-2 focus:ring-lime/15 [&::-webkit-search-cancel-button]:hidden"
            />
            {draft && (
              <button
                type="button"
                aria-label="Очистить поиск"
                onClick={() => setDraft("")}
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-mut2 transition hover:bg-raise hover:text-fg"
              >
                <IconX size={15} />
              </button>
            )}
          </div>
          <button
            type="submit"
            aria-label="Найти события"
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-lime px-3.5 text-[12px] font-extrabold text-ink transition hover:bg-lime/90 sm:px-4"
          >
            <span className="hidden sm:inline">Найти</span>
            <IconArrow size={16} />
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[10.5px] text-mut2">Попробуйте:</span>
          {QUICK_SEARCHES.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => goToSearch(item)}
              className="rounded-full border border-line bg-panel px-2.5 py-1 text-[10.5px] font-semibold text-mut transition hover:border-lime/40 hover:text-fg"
            >
              {item}
            </button>
          ))}
        </div>
      </section>

      {query ? (
        <>
          <div className="mb-2.5 flex items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-bold">Найденные события</h2>
            <span aria-live="polite" className="tnum text-[11.5px] text-mut2">
              {results.length} {plural(results.length, "событие", "события", "событий")}
            </span>
          </div>
          {results.length ? (
            <div className="mx-auto max-w-[820px] space-y-2.5">
              {results.map((event) => (
                <MatchRow
                  key={event.key}
                  ev={event}
                  date
                  standalone
                  result={event.kind === "sport"}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-line2 bg-panel/60 px-4 py-8 text-center">
              <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-raise text-mut2">
                <IconSearch size={19} />
              </span>
              <h2 className="mt-3 text-[14px] font-bold">По запросу «{query}» ничего не найдено</h2>
              <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-mut2">
                Попробуйте другое название, только часть команды или выберите один из вариантов выше.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                {QUICK_SEARCHES.slice(0, 3).map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => goToSearch(item)}
                    className="rounded-full border border-line bg-panel px-3 py-1.5 text-[11px] font-semibold text-lime hover:border-lime/40"
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="rounded-2xl border border-line bg-panel px-4 py-7 text-center">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-raise text-lime">
            <IconSearch size={19} />
          </span>
          <h2 className="mt-3 text-[14px] font-bold">Начните с названия команды</h2>
          <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-mut2">
            Например, «Северсталь» — найдём все матчи с этой командой в расписании и среди завершённых событий.
          </p>
          <p className="mt-3 text-[10.5px] text-mut2">Поиск также работает по названию лиги и аббревиатуре команды.</p>
        </div>
      )}

      {query && results.length > 0 && (
        <p className="mt-3 text-center text-[10.5px] text-mut2">
          Нажмите на событие, чтобы открыть его прогнозы и аналитику.
        </p>
      )}
    </div>
  );
}
