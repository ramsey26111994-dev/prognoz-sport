"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import type { Cat, Day, Ev } from "@/lib/types";
import { fmtLong, fmtTime, pct, plural } from "@/lib/format";
import { ExpressBlock } from "./Express";
import { SuperExpressBlock } from "./SuperExpress";
import { dayOf, useData } from "./data";
import { liveSportRank, sortLiveEventsBySport } from "@/lib/eventTiming";
import { MatchRow } from "./MatchRow";
import { warmEventDetails } from "./useEventDetails";
import { IconGamepad, IconGrid, IconRefresh } from "./icons";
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

type FeedGroup = { key: string; events: Ev[]; delayed: boolean };

function makeFeedGroups(events: Ev[], delayed = false): FeedGroup[] {
  const byLeague = new Map<string, Ev[]>();
  for (const event of events) byLeague.set(event.leagueKey, [...(byLeague.get(event.leagueKey) ?? []), event]);
  return [...byLeague.entries()].map(([leagueKey, group]) => ({
    key: `${delayed ? "delayed" : "event"}:${leagueKey}`,
    events: group,
    delayed,
  }));
}

function EventGroupCard({ group, live, date }: { group: FeedGroup; live?: boolean; date?: boolean }) {
  const first = group.events[0];
  return (
    <Card className={`mb-3 break-inside-avoid overflow-hidden ${group.delayed ? "border-gold/25" : ""}`}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="text-mut">
          <CatIcon cat={first.cat} size={15} />
        </span>
        <span className="truncate text-[13.5px] font-bold">{first.league}</span>
        <span className="shrink-0 text-[11.5px] text-mut2">{first.country}</span>
        {group.delayed && (
          <span
            title="Старт пропущен, фид ещё не обновил статус"
            className="ml-auto shrink-0 rounded-full border border-gold/35 bg-gold/10 px-2 py-0.5 text-[10px] font-bold text-gold"
          >
            Задержка матча
          </span>
        )}
      </div>
      {group.events.map((event) => (
        <MatchRow key={event.key} ev={event} date={date} live={live} />
      ))}
    </Card>
  );
}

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
    <div className="search-frost mb-3">
      <Card className="highlight-frost-inner overflow-hidden border-0 bg-panel/95">
        <div className="flex items-start gap-2.5 border-b border-sky/20 bg-gradient-to-br from-sky/15 via-sky/10 to-lime/10 px-3 py-3">
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky text-[13px] font-extrabold text-ink shadow-[0_0_16px_rgba(108,198,255,0.35)]">i</span>
          <p className="text-[12.5px] leading-relaxed text-fg/90">
            <b className="text-sky">Нажмите на матч: внутри есть другие прогнозы.</b> У каждого события своя страница с отдельными ставками на победу, тотал и фору, составами и травмами.
          </p>
        </div>
        <div className="bg-panel2/40 px-3 py-2.5">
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
        </div>
      </Card>
    </div>
  );
}


/** «Сенсация дня»: одно событие, где модель сильнее всего расходится с коэффициентом. Компактная карточка. */
function SensationalCard({ ev }: { ev: Ev }) {
  const p = ev.pred!;
  const marketP = p.noVigP ?? (p.odds ? 1 / p.odds : null);
  const gap = marketP != null ? Math.round((p.p - marketP) * 100) : null;
  return (
    <Link
      href={`/match/${encodeURIComponent(ev.key)}`}
      prefetch={false}
      onMouseEnter={() => warmEventDetails(ev.key)}
      onTouchStart={() => warmEventDetails(ev.key)}
      className="mb-2.5 block overflow-hidden rounded-lg border border-gold/45 bg-gradient-to-br from-gold/12 via-panel to-panel px-2.5 py-2 hover:border-gold/65"
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1 rounded bg-gold px-1.5 py-px text-[10px] font-extrabold uppercase tracking-wide text-ink">
          💥 Сенсация дня
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-mut">
          {ev.league} · {fmtTime(ev.ts)} МСК
        </span>
        <span className="shrink-0 text-[11px] font-semibold text-gold">Открыть →</span>
      </div>

      <div className="mt-1.5 flex items-center gap-1.5">
        <Logo src={ev.homeLogo} abbr={ev.home} size={20} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{ev.home}</span>
        <span className="text-[11px] font-bold text-mut2">—</span>
        <span className="min-w-0 flex-1 truncate text-right text-[13px] font-bold">{ev.away}</span>
        <Logo src={ev.awayLogo} abbr={ev.away} size={20} />
      </div>

      <div className="mt-1 flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">
          <span className="text-gold">★</span> {p.label}
        </span>
        <span className="tnum shrink-0 text-[17px] font-extrabold leading-none text-gold">{(p.odds ?? p.fair).toFixed(2)}</span>
        <span className="shrink-0 text-[10px] text-mut">{p.odds ? `кф ${p.book}` : "кф модели"}</span>
      </div>

      <div className="tnum mt-0.5 truncate text-[10.5px] leading-snug text-mut">
        модель {pct(p.p)}
        {marketP != null ? ` · рынок ${pct(marketP)}` : ""}
        {gap != null && gap >= 3 ? ` · расхождение +${gap} п.п.` : ""}
        {p.score ? ` · счёт ${p.score.join(":")}` : ""}
        {p.edge != null ? ` · edge +${(p.edge * 100).toFixed(1).replace(".", ",")}%` : ""}
        {p.ev != null ? ` · EV +${(p.ev * 100).toFixed(1).replace(".", ",")}%` : ""}
      </div>
    </Link>
  );
}

export function Feed({ kind, initialDay = "today" }: { kind: "sport" | "esport"; initialDay?: Day }) {
  const { snap, busy, refresh } = useData();
  const sport = kind === "sport";
  const [day, setDay] = useState<Day>(initialDay);
  const [cat, setCat] = useState("all");
  const [limit, setLimit] = useState(40);
  const counts = snap.counts[kind];
  const expand = snap.quota.expandedWindow;

  const bucket = useMemo(
    () => snap.events.filter((e) => e.kind === kind && dayOf(e, snap.now, expand) === day),
    [snap, kind, day, expand],
  );

  // В «Прошедших» сортируем СТРОГО сверху вниз от только что завершившихся новых к более старым!
  const list = useMemo(() => {
    // Чип «Задержка матча»: только просроченные события, независимо от дня
    if (cat === "delayed" && day === "live") {
      const delayed = snap.events.filter((e) => e.kind === kind && dayOf(e, snap.now, expand) === "delayed");
      return sport ? sortLiveEventsBySport(delayed) : delayed;
    }
    const filtered = bucket.filter((e) => cat === "all" || (sport ? e.cat : e.game) === cat);
    if (day === "past") {
      return [...filtered].sort((a, b) => (b.finishedAt ?? b.ts) - (a.finishedAt ?? a.ts) || b.ts - a.ts);
    }
    if (day === "live" && sport) return sortLiveEventsBySport(filtered);
    return filtered;
  }, [bucket, cat, sport, day, snap, kind, expand]);

  const total = cat === "delayed" ? list.length : counts[day][cat] ?? list.length;

  const groups = useMemo(() => {
    if (day === "past") return [];
    return makeFeedGroups(list.slice(0, limit), day === "live" && cat === "delayed");
  }, [list, limit, day, cat]);

  // Задержанные матчи сохраняем как отдельную пометку, но объединяем их с
  // основными карточками: тогда теннис не может оказаться выше из-за отдельного
  // блока «Задержка матча». В самой вкладке лайва все неподтверждённые pre
  // получают обязательный LIVE-индикатор.
  const delayedGroups = useMemo(() => {
    if (day !== "live" || cat === "delayed") return [];
    const delayed = snap.events.filter((e) => {
      if (e.kind !== kind || dayOf(e, snap.now, expand) !== "delayed") return false;
      return cat === "all" || (sport ? e.cat : e.game) === cat;
    });
    return makeFeedGroups(sport ? sortLiveEventsBySport(delayed) : delayed, true);
  }, [snap, kind, day, cat, sport, expand]);

  const displayGroups = useMemo(() => {
    if (day !== "live" || cat === "delayed") return groups;
    return [...groups, ...delayedGroups]
      .map((group, index) => ({ group, index }))
      .sort((a, b) => liveSportRank(a.group.events[0].cat) - liveSportRank(b.group.events[0].cat) || a.index - b.index)
      .map(({ group }) => group);
  }, [day, cat, groups, delayedGroups]);

  const delayedTotal = useMemo(
    () => snap.events.filter((e) => e.kind === kind && dayOf(e, snap.now, expand) === "delayed").length,
    [snap, kind, expand],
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

      {day === "today" && snap.sensational ? <SensationalCard ev={snap.sensational} /> : null}

      <div role="group" aria-label="Период" className="mb-3 grid grid-cols-4 gap-1.5 sm:gap-2">
        {DAYS.map(([d, t]) => (
          <button
            key={d}
            onClick={() => {
              setDay(d);
              setCat((current) => (current === "delayed" ? "all" : current));
              setLimit(40);
            }}
            aria-pressed={day === d}
            className={`flex h-[50px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl border text-[12px] font-semibold leading-tight sm:h-10 sm:flex-row sm:gap-2 sm:text-[13px] ${
              day === d ? "border-lime/45 bg-lime/10 text-fg" : "border-line bg-panel text-mut hover:text-fg"
            }`}
          >
            <span className="flex items-center gap-1.5">
              {d === "live" && <LiveDot />}
              {t}
            </span>
            <span className={`tnum text-[11px] font-semibold ${day === d ? "text-lime" : "text-mut2"}`}>{counts[d].all ?? 0}</span>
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
        {sport && day === "live" && (
          <Tile
            label="Задержка матча"
            n={delayedTotal}
            icon={
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            }
            on={cat === "delayed"}
            onClick={() => {
              setCat("delayed");
              setLimit(40);
            }}
          />
        )}
      </div>

      {sport ? (
        <>
          <div className="mb-1 flex justify-end">
            <button
              type="button"
              aria-label="Открыть экспрессы дня"
              onClick={() => window.dispatchEvent(new CustomEvent("prognoz:toggle-expresses"))}
              className="rounded-full border border-gold/50 bg-gold/10 px-2.5 py-0.5 text-[11px] font-bold text-gold hover:bg-gold/20"
            >
              (нажми) ↓
            </button>
          </div>
          <div className="grid items-start gap-0 xl:grid-cols-2">
            <ExpressBlock />
            <SuperExpressBlock />
          </div>
        </>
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
          {day === "past" ? "Завершённые события" : day === "live" ? "Идут сейчас" : "Расписание и прогнозы"}
        </h2>
        <span className="tnum text-[12px] text-mut2">
          {total} {plural(total, "событие", "события", "событий")}
          {day !== "past" && ` · высокий шанс (≥75%): ${greenCount}`}
        </span>
      </div>

      {!list.length && !delayedGroups.length ? (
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
            <MatchRow key={e.key} ev={e} date standalone result={sport} />
          ))}
        </div>
      ) : (
        <div className={day === "live" ? "grid gap-3 md:grid-cols-2" : "gap-3 md:columns-2"}>
          {displayGroups.map((group) => (
            <EventGroupCard key={group.key} group={group} live={day === "live"} date={day === "tomorrow"} />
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
