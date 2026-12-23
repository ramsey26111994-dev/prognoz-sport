"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { Cat, Day, Ev } from "@/lib/types";
import { fmtLong, fmtTime, pct, plural } from "@/lib/format";
import { dayOf, useData } from "./data";
import { MatchRow } from "./MatchRow";
import { IconChevron, IconGamepad, IconGrid, IconRefresh, IconZap } from "./icons";
import { Card, CatIcon, LiveDot, Logo } from "./ui";

const DAYS: [Day, string][] = [
  ["today", "Сегодня"],
  ["tomorrow", "Завтра"],
  ["live", "В лайве"],
  ["past", "Прошедшие"],
];
const SPORT: [string, string][] = [
  ["all", "Все"],
  ["football", "Футбол"],
  ["hockey", "Хоккей"],
  ["basketball", "Баскетбол"],
  ["tennis", "Теннис"],
  ["volleyball", "Волейбол"],
  ["esports", "Киберспорт"],
];
const GAMES: [string, string][] = [
  ["all", "Все"],
  ["dota2", "Dota 2"],
  ["cs2", "CS2"],
  ["lol", "LoL"],
  ["valorant", "Valorant"],
  ["pubg", "PUBG"],
  ["r6", "Rainbow Six"],
  ["rl", "Rocket League"],
];

function Tile({
  label,
  n,
  icon,
  on,
  ...rest
}: {
  label: string;
  n: number;
  icon: ReactNode;
  on?: boolean;
  href?: string;
  onClick?: () => void;
}) {
  const cls = `flex h-11 min-w-0 items-center gap-2 rounded-xl border px-2.5 text-left ${
    on ? "border-line2 bg-raise text-fg" : "border-line bg-panel text-mut hover:text-fg"
  }`;
  const body = (
    <>
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{label}</span>
      <span
        className={`tnum shrink-0 rounded-full px-1.5 text-[11.5px] font-semibold leading-5 ${
          on ? "bg-fg text-ink" : "bg-raise text-mut"
        }`}
      >
        {n}
      </span>
    </>
  );
  return rest.href ? (
    <Link href={rest.href} className={cls}>
      {body}
    </Link>
  ) : (
    <button onClick={rest.onClick} aria-pressed={on} className={cls}>
      {body}
    </button>
  );
}

/** Подсказка наверху сайта: объяснение цветовой подсветки вероятности захода прогноза. */
function HighlightLegend() {
  const [infoOpen, setInfoOpen] = useState(false);
  return (
    <Card className="mb-3 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
        <span className="font-semibold text-mut">Подсветка шанса на исход:</span>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-ok/40 bg-ok/12 px-2 py-0.5 font-semibold text-ok">
          <span className="h-2 w-2 rounded-full bg-ok" />
          ≥ 75% · высокий шанс
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-away/40 bg-away/12 px-2 py-0.5 font-semibold text-away">
          <span className="h-2 w-2 rounded-full bg-away" />
          60–74% · средний шанс
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-bad/40 bg-bad/12 px-2 py-0.5 font-semibold text-bad">
          <span className="h-2 w-2 rounded-full bg-bad" />
          &lt; 60% · слабый / риск
        </span>
        <button
          type="button"
          onClick={() => setInfoOpen(!infoOpen)}
          aria-expanded={infoOpen}
          className="ml-auto rounded-md border border-line bg-panel2 px-2 py-0.5 text-[11px] font-semibold text-mut hover:text-fg"
        >
          {infoOpen ? "Скрыть подсказку" : "Что это значит?"}
        </button>
      </div>
      {infoOpen && (
        <p className="mt-2 border-t border-line pt-2 text-[11.5px] leading-relaxed text-mut">
          Каждое событие автоматически окрашивается по расчётной вероятности прохода модели (учитываются линия без маржи, форма за 10 туров, H2H, травмы и дни отдыха с прошлого матча).{" "}
          <b className="text-ok">Зелёным</b> выделены самые надёжные рынки (от 75%),{" "}
          <b className="text-away">оранжевым</b> — умеренные варианты (60–74%),{" "}
          <b className="text-bad">красным</b> — матчи без перевеса с повышенным риском.
        </p>
      )}
    </Card>
  );
}

/** Экспресс дня: два независимых прогноза с высокой вероятностью и суммарным кф 1.45–2.85. */
function expresses(list: Ev[]) {
  const legs = list
    .filter((e) => e.state === "pre" && e.pred?.published && e.pred.odds)
    .sort((a, b) => (b.pred!.ev ?? 0) + b.pred!.p - ((a.pred!.ev ?? 0) + a.pred!.p))
    .slice(0, 14);
  const pairs: { a: Ev; b: Ev; k: number; p: number }[] = [];
  legs.forEach((a, i) =>
    legs.slice(i + 1).forEach((b) => {
      const k = a.pred!.odds! * b.pred!.odds!;
      if (k >= 1.45 && k <= 2.85) pairs.push({ a, b, k, p: a.pred!.p * b.pred!.p });
    }),
  );
  const used = new Set<string>();
  return pairs
    .sort((x, y) => y.p - x.p)
    .filter(({ a, b }) => !used.has(a.key) && !used.has(b.key) && !!used.add(a.key) && !!used.add(b.key))
    .slice(0, 3);
}

export function Feed({ kind }: { kind: "sport" | "esport" }) {
  const { snap, busy, refresh } = useData();
  const sport = kind === "sport";
  const [day, setDay] = useState<Day>("today");
  const [cat, setCat] = useState("all");
  const [limit, setLimit] = useState(40);
  const [open, setOpen] = useState(false);
  const counts = snap.counts[kind];
  const expand = snap.quota.expandedWindow;

  const bucket = useMemo(
    () => snap.events.filter((e) => e.kind === kind && dayOf(e, snap.now, expand) === day),
    [snap, kind, day, expand],
  );

  // В «Прошедших» сортируем СТРОГО сверху вниз от только что завершившихся новых к более старым!
  const list = useMemo(() => {
    const filtered = bucket.filter((e) => cat === "all" || (sport ? e.cat : e.game) === cat);
    if (day === "past") {
      return [...filtered].sort((a, b) => (b.finishedAt ?? b.ts) - (a.finishedAt ?? a.ts) || b.ts - a.ts);
    }
    return filtered;
  }, [bucket, cat, sport, day]);

  const total = counts[day][cat] ?? list.length;

  const groups = useMemo(() => {
    if (day === "past") return [];
    const m = new Map<string, Ev[]>();
    for (const e of list.slice(0, limit)) m.set(e.leagueKey, [...(m.get(e.leagueKey) ?? []), e]);
    return [...m.values()];
  }, [list, limit, day]);

  const ex = useMemo(
    () => (sport ? expresses(snap.events.filter((e) => e.kind === "sport" && dayOf(e, snap.now, expand) === "today")) : []),
    [snap, sport, expand],
  );
  const es = snap.stats.esports;
  const esN = Object.values(snap.counts.esport).reduce((s, c) => s + (c.all ?? 0), 0);
  const greenCount = list.filter((e) => (e.pred?.p ?? 0) >= 0.75).length;
  const synced = sport ? snap.syncedAt : snap.esportsAt;

  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[18px] font-bold leading-tight">{sport ? fmtLong(snap.now) : "Прогнозы киберспорта"}</h1>
          <p className="tnum text-[11.5px] text-mut2">
            Обновлено в {fmtTime(synced || snap.now)} МСК · {sport ? "лайв каждые 90 с · поиск матчей каждые 3 ч" : "каждые 15 минут"}
          </p>
        </div>
        <button
          onClick={() => void refresh()}
          disabled={busy}
          aria-label="Обновить"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-panel text-mut hover:text-fg"
        >
          <IconRefresh size={16} className={busy ? "spin" : ""} />
        </button>
      </div>

      <HighlightLegend />

      <div role="group" aria-label="Период" className="mb-3 grid grid-cols-4 border-b border-line">
        {DAYS.map(([d, t]) => (
          <button
            key={d}
            onClick={() => {
              setDay(d);
              setLimit(40);
            }}
            aria-pressed={day === d}
            className={`relative flex h-10 items-center justify-center gap-1 text-[12px] font-semibold sm:gap-1.5 sm:text-[13px] ${
              day === d ? "text-fg" : "text-mut2 hover:text-fg"
            }`}
          >
            {d === "live" && <LiveDot />}
            {t}
            <span className="tnum text-[11px] font-medium text-mut2">{counts[d].all ?? 0}</span>
            {day === d && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-lime" />}
          </button>
        ))}
      </div>

      <div className={`mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 ${sport ? "lg:grid-cols-[repeat(7,auto)]" : "lg:grid-cols-[repeat(8,auto)]"}`}>
        {(sport ? SPORT : GAMES).map(([id, t]) => (
          <Tile
            key={id}
            label={t}
            n={id === "esports" ? esN : (counts[day][id] ?? 0)}
            icon={id === "all" ? <IconGrid size={16} /> : sport ? <CatIcon cat={id as Cat} /> : <IconGamepad size={16} />}
            on={cat === id}
            {...(id === "esports"
              ? { href: "/esports" }
              : {
                  onClick: () => {
                    setCat(id);
                    setLimit(40);
                  },
                })}
          />
        ))}
      </div>

      {sport ? (
        <Card className="mb-4">
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex h-11 w-full items-center gap-2 px-3 text-left">
            <IconZap size={16} className="text-gold" />
            <span className="text-[13px] font-semibold">Экспрессы дня</span>
            <span className="text-[11px] text-mut2">подборки модели</span>
            <span className="tnum ml-auto text-[12px] text-mut">{ex.length}</span>
            <IconChevron size={14} className={`text-mut2 ${open ? "rotate-90" : ""}`} />
          </button>
          {open && (
            <div className="grid gap-2 border-t border-line p-3 md:grid-cols-3">
              {!ex.length && (
                <p className="text-[12px] text-mut">Сейчас нет двух подходящих котировок в экспресс. Подборка обновится автоматически.</p>
              )}
              {ex.map((x) => (
                <div key={x.a.key} className="rounded-xl bg-panel2 p-2.5">
                  {[x.a, x.b].map((e) => (
                    <Link key={e.key} href={`/match/${encodeURIComponent(e.key)}`} prefetch={false} className="flex items-center gap-1.5 py-1">
                      <Logo src={e.homeLogo} abbr={e.homeAbbr} size={20} />
                      <Logo src={e.awayLogo} abbr={e.awayAbbr} size={20} />
                      <span className="min-w-0 flex-1 truncate text-[12px]">{e.pred!.label}</span>
                      <b className="tnum text-[12px]">{e.pred!.odds!.toFixed(2)}</b>
                    </Link>
                  ))}
                  <div className="tnum mt-1 flex justify-between border-t border-line pt-1.5 text-[12px] text-mut">
                    <span>Вероятность {pct(x.p)}</span>
                    <b className="text-lime">кф {x.k.toFixed(2)}</b>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : (
        <div className="mb-4 grid grid-cols-4 gap-2">
          {[
            ["Точность", es.n ? pct(es.won / es.n) : es.retroN ? pct(es.retroWon / es.retroN) : "—", es.n ? "живая" : "архив"],
            ["Расчётов", es.n || es.retroN, es.n ? "живых" : "архив"],
            ["Ср. кф", es.avgOdds?.toFixed(2) ?? "—", "модельный"],
            ["Порог", `${Math.round(snap.stats.config.noLineMinP * 100)}%`, "модель серии"],
          ].map(([a, b, c]) => (
            <div key={a} className="rounded-xl border border-line bg-panel px-2.5 py-2">
              <div className="truncate text-[11px] text-mut2">{a}</div>
              <div className="tnum text-[16px] font-bold leading-tight">{b}</div>
              <div className="truncate text-[10.5px] text-mut2">{c}</div>
            </div>
          ))}
        </div>
      )}

      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-bold">
          {day === "past" ? "Завершённые события (от новых к старым)" : day === "live" ? "Идут сейчас" : "Расписание и прогнозы"}
        </h2>
        <span className="tnum text-[12px] text-mut2">
          {total} {plural(total, "событие", "события", "событий")}
          {day !== "past" && ` · высокий шанс (≥75%): ${greenCount}`}
        </span>
      </div>

      {!list.length ? (
        <Card className="px-4 py-8 text-center text-[13px] text-mut">
          {day === "live"
            ? "В выбранной категории сейчас нет идущих матчей."
            : cat !== "all"
              ? "По выбранному фильтру на этот день матчей в календаре нет."
              : "На выбранный день матчей нет."}{" "}
          {(day !== "today" || cat !== "all") && (
            <button
              onClick={() => {
                setDay("today");
                setCat("all");
              }}
              className="font-semibold text-lime"
            >
              Показать все матчи сегодня
            </button>
          )}
        </Card>
      ) : day === "past" ? (
        /* Строгая хронологическая последовательность сверху вниз: от только что завершившихся к старым */
        <div className="mx-auto max-w-[760px] space-y-2.5">
          {list.slice(0, limit).map((e) => (
            <MatchRow key={e.key} ev={e} date standalone />
          ))}
        </div>
      ) : (
        <div className="gap-3 md:columns-2">
          {groups.map((g) => (
            <Card key={g[0].leagueKey} className="mb-3 break-inside-avoid overflow-hidden">
              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <span className="text-mut">
                  <CatIcon cat={g[0].cat} size={15} />
                </span>
                <span className="truncate text-[13.5px] font-bold">{g[0].league}</span>
                <span className="shrink-0 text-[11.5px] text-mut2">{g[0].country}</span>
              </div>
              {g.map((e) => (
                <MatchRow key={e.key} ev={e} date={day === "tomorrow"} />
              ))}
            </Card>
          ))}
        </div>
      )}

      {limit < list.length && (
        <button
          onClick={() => setLimit(limit + 60)}
          className="mt-3 h-11 w-full rounded-xl border border-line bg-panel text-[13px] font-semibold text-mut hover:text-fg"
        >
          Показать ещё {Math.min(60, list.length - limit)} из {total - limit}
        </button>
      )}
    </div>
  );
}

export function SavedFeed() {
  const { saved } = useData();
  return (
    <div>
      <h1 className="mb-1 text-[18px] font-bold">Сохранённое</h1>
      <p className="mb-3 text-[12px] text-mut2">Хранится в вашем браузере. Счёт и расчёт прогноза обновляются автоматически.</p>
      {saved.length ? (
        <div className="mx-auto max-w-[760px] space-y-2.5">
          {saved.map((e) => (
            <MatchRow key={e.key} ev={e} date standalone />
          ))}
        </div>
      ) : (
        <Card className="px-4 py-8 text-center text-[13px] text-mut">
          Нажмите на закладку в карточке матча, и он появится здесь.{" "}
          <Link href="/" className="font-semibold text-lime">
            К матчам
          </Link>
        </Card>
      )}
    </div>
  );
}
