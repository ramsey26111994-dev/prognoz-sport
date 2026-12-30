"use client";

import Link from "next/link";
import { useState } from "react";
import type { Detail, Ev, Game, Injury, InjuryStatus, Leader, PlayerChange, RestSide, SourceCheck, TableRow, TeamImpact } from "@/lib/types";
import { coefText, fmtDay, fmtTime, pct } from "@/lib/format";
import { probTier } from "@/lib/http";
import { formWindow, gameResult, h2hView, recentGames } from "@/lib/game";
import { eventDisplayOdds } from "@/lib/odds";
import { fillLeaderPhotos, leaderNumber, lineupPhotoCandidates } from "@/lib/leaders";
import { useData } from "./data";
import { useEventDetails } from "./useEventDetails";
import { TacticalBoard, type TeamSideMeta } from "./Board";
import { AWAY, Compare, FormBars, HOME, Outcome, ScoreMap, type Side } from "./charts";
import { IconBookmark, IconChevron } from "./icons";
import { OddsMovement } from "./OddsMovement";
import { SportScoreAttribution } from "./SportScoreAttribution";
import { Block, Card, CatIcon, Checks, Flag, FormPill, JerseyBadge, LiveDot, Logo, NoDataBox, Photo, Status } from "./ui";

const avg = (g: Game[], f: (x: Game) => number) => (g.length ? g.reduce((s, x) => s + f(x), 0) / g.length : 0);
const f1 = (n: number) => n.toFixed(1).replace(".", ",");
const fmtDateShort = (ts: number) =>
  new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", year: "2-digit" }).format(ts);

const Dots = ({ g }: { g: Game[] }) => {
  // Не показываем короткий список, если история пришла из двух источников
  // с дублями. Пустые слоты подписаны: мы не выдумываем отсутствующие матчи.
  const games = formWindow(g, 5);
  const slots: (Game | null)[] = [...Array<null>(5 - games.length).fill(null), ...games];
  return (
    <span className="flex gap-1" aria-label={`Форма: последние пять матчей, доступно ${games.length}`}>
      {slots.map((x, i) => {
        if (!x)
          return (
            <span
              key={`empty-${i}`}
              title="Нет данных об этом матче"
              aria-label="Нет данных"
              className="h-2 w-2 rounded-full border border-dashed border-mut2/60 bg-mut2/10"
            />
          );
        const result = gameResult(x);
        const label = result === "W" ? "победа" : result === "L" ? "поражение" : "ничья";
        return (
          <span
            key={x.id}
            title={`${x.opp} ${x.gf}:${x.ga} · ${label}`}
            aria-label={label}
            className={`h-2 w-2 rounded-full ${result === "W" ? "bg-ok" : result === "L" ? "bg-bad" : "bg-gold"}`}
          />
        );
      })}
    </span>
  );
};

const REST_TONE: Record<RestSide["tone"], { badge: string; bar: string; text: string }> = {
  danger: {
    badge: "border-bad/40 bg-bad/15 text-bad",
    bar: "linear-gradient(90deg, #e11d48, #fb7185)",
    text: "text-bad",
  },
  warn: {
    badge: "border-away/40 bg-away/15 text-away",
    bar: "linear-gradient(90deg, #d97706, #fbbf24)",
    text: "text-away",
  },
  optimal: {
    badge: "border-ok/40 bg-ok/15 text-ok",
    bar: "linear-gradient(90deg, #16a34a, #a3e635)",
    text: "text-ok",
  },
  good: {
    badge: "border-sky/40 bg-sky/15 text-sky",
    bar: "linear-gradient(90deg, #0284c7, #38bdf8)",
    text: "text-sky",
  },
  rust: {
    badge: "border-purple-400/40 bg-purple-500/15 text-purple-300",
    bar: "linear-gradient(90deg, #7c3aed, #a78bfa)",
    text: "text-purple-300",
  },
  unknown: {
    badge: "border-line bg-raise text-mut2",
    bar: "linear-gradient(90deg, #334155, #64748b)",
    text: "text-mut",
  },
};

function RestSection({ rest, home, away }: { rest: Detail["rest"]; home: Side; away: Side }) {
  if (!rest || (rest.home.days == null && rest.away.days == null)) {
    return (
      <NoDataBox
        title="Даты предыдущих игр не найдены в календаре"
        note="Как только команды проведут официальные туры, здесь появится точный расчёт часов и дней восстановления."
      />
    );
  }
  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {(
          [
            [home, rest.home],
            [away, rest.away],
          ] as const
        ).map(([s, r]) => {
          const st = REST_TONE[r.tone];
          return (
            <div key={s.name} className="rounded-xl border border-line bg-panel2 p-3">
              <div className="flex items-center gap-2">
                <Logo src={s.logo} abbr={s.abbr} size={24} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-bold">{s.name}</span>
                <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${st.badge}`}>
                  {r.label}
                </span>
              </div>

              <div className="mt-2.5 flex items-baseline justify-between">
                <div>
                  <span className={`tnum text-[22px] font-extrabold leading-none ${st.text}`}>
                    {r.days != null ? `${f1(r.days)} дн.` : "—"}
                  </span>
                  {r.hours != null && <span className="tnum ml-1.5 text-[11px] text-mut2">({r.hours} ч)</span>}
                </div>
                <span className="tnum text-[11px] font-semibold text-mut">свежесть {r.freshness}%</span>
              </div>

              <div className="mt-2 h-2 overflow-hidden rounded-full bg-raise">
                <div className="h-full rounded-full" style={{ width: `${r.freshness}%`, background: st.bar }} />
              </div>

              <div className="mt-1.5 truncate text-[11px] text-mut2">
                {r.lastTs ? `Прошлый матч: ${fmtDateShort(r.lastTs)} · ${r.lastOpp}` : "Предшествующий тур не указан"}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel2 px-3 py-2 text-[11.5px]">
        <span className="text-mut">{rest.summary}</span>
        {rest.shiftPp !== 0 && (
          <b className="tnum shrink-0 rounded-md bg-lime/12 px-2 py-0.5 text-lime">
            влияние: {rest.shiftPp > 0 ? "+" : ""}
            {f1(rest.shiftPp)} п.п.
          </b>
        )}
      </div>
    </div>
  );
}

const STATUS_RU: Record<InjuryStatus, string> = { Out: "не сыграет", Doubtful: "вряд ли сыграет", Questionable: "под вопросом", Probable: "скорее сыграет" };
const TIER: Record<1 | 2 | 3, [string, string]> = { 1: ["звезда", "bg-bad/18 text-bad"], 2: ["ротация", "bg-gold/15 text-gold"], 3: ["запас", "bg-raise text-mut"] };
const num1 = (v: number) => v.toFixed(1).replace(".", ",");
const sg = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${num1(Math.abs(v))}`;

function InjuriesCol({ list, side, official, judged, impact, tennis }: { tennis?: boolean; list: Injury[]; side: Side; official: boolean; judged: boolean; impact?: TeamImpact | null }) {
  const sorted = [...list].sort((a, b) => (a.impact?.pp ?? 0) - (b.impact?.pp ?? 0));
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold">
        <Logo src={side.logo} abbr={side.abbr} size={20} />
        <span className="truncate">{side.name}</span>
        <span className="tnum ml-auto shrink-0 text-mut2">{impact && impact.pp < 0 ? `${sg(impact.pp)} п.п.` : list.length}</span>
      </div>
      {!list.length && <p className="rounded-lg bg-panel2 px-2.5 py-2 text-[11.5px] text-mut2">{official ? "В списке потерь никого нет" : tennis ? "За последние 60 дней снятий нет" : judged ? "Постоянные игроки последних матчей не пропускали" : "Полных заявок последних матчей нет"}</p>}
      <div className="space-y-1">
        {sorted.slice(0, 8).map((i) => {
          const m = i.impact;
          return (
            <div key={i.name} className="rounded-lg bg-panel2 px-2 py-1.5">
              <div className="flex items-center gap-2">
                <Photo src={i.photo} name={i.name} size={28} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-[12px] font-semibold">
                    <Flag src={i.flag} title={i.nat} />
                    <span className="truncate">{i.name}</span>
                    {m ? (
                      <span className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${TIER[m.tier][1]}`}>{TIER[m.tier][0]}</span>
                    ) : (
                      i.pos && <span className="ml-auto shrink-0 text-[10px] text-mut2">{i.pos}</span>
                    )}
                  </div>
                  <div className={`text-[10.5px] leading-snug ${i.unsure ? "text-gold" : "text-bad"}`}>
                    {i.status ? `${STATUS_RU[i.status]}${i.reason && i.reason !== STATUS_RU[i.status] ? ` · ${i.reason}` : ""}` : i.unsure && !i.predicted && !/вопрос/i.test(i.reason) ? `Под вопросом: ${i.reason.toLowerCase()}` : i.reason}
                  </div>
                </div>
              </div>
              {m && (
                <div className="tnum mt-1 border-t border-line pt-1 text-[10.5px] leading-snug text-mut2">
                  {[m.mpg != null && `${num1(m.mpg)} мин`, m.usg != null && `USG ${Math.round(m.usg)}%`, m.bpm != null && `BPM ${sg(m.bpm)}`].filter(Boolean).join(" · ")}
                  {m.weight > 0 ? (
                    <b className="block text-fg/90">
                      шанс {sg(m.pp)} п.п. · тотал {sg(m.total)}
                      {m.missed > 0 && <span className="block font-normal text-mut2">учтено частично: пропустил {m.missed} из {m.games} последних матчей</span>}
                    </b>
                  ) : (
                    <span className="block">
                      на прогноз не влияет{m.games > 0 && m.missed > 0 ? `: пропустил ${m.missed} из ${m.games} последних матчей, форма уже без него` : ""}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {list.length > 8 && <p className="text-[11px] text-mut2">и ещё {list.length - 8}</p>}
      </div>
    </div>
  );
}

function LeadersGroup({ list, side, color, max }: { list: Leader[]; side: Side; color: string; max: number }) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-bold">
        <Logo src={side.logo} abbr={side.abbr} size={20} />
        <span className="truncate">{side.name}</span>
      </div>
      {!list.length && <p className="rounded-lg bg-panel2 px-2.5 py-2 text-[11.5px] text-mut2">Протоколов последних матчей с фамилиями нет</p>}
      <div className="space-y-1.5">
        {list.slice(0, 3).map((l, i) => (
          <div key={`${l.name}-${i}`} className="rounded-xl border border-line bg-panel2 p-2.5">
            <div className="flex items-center gap-2.5">
              <span className="tnum flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-raise text-[11px] font-bold text-mut">
                {i + 1}
              </span>
              <Photo src={l.photo} name={l.name} number={leaderNumber(l)} size={34} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[13px] font-bold">
                  <Flag src={l.flag} />
                  <span className="truncate">{l.name}</span>
                </div>
                <div className="truncate text-[11px] text-mut2">{l.sub}</div>
              </div>
              <b className="tnum shrink-0 text-[13.5px] font-extrabold">{l.text}</b>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raise">
              <div className="h-full rounded-full" style={{ width: `${Math.min(100, (l.value / max) * 100)}%`, background: color }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** «WTA №700»; в паре места обоих игроков, у начинающих рейтинга может не быть. */
function rankLong(tour: string, r: (number | null)[]) {
  return r.some((x) => x) ? `${tour ? `${tour} ` : ""}№${r.map((x) => x ?? "б/р").join(" / ")}` : "без рейтинга";
}

function goalDiff(goals: string): number {
  if (!(goals ?? "").includes(":")) {
    const v = parseInt(goals ?? "", 10);
    return isFinite(v) ? v : 0;
  }
  const [gf, ga] = (goals ?? "").split(":").map((x) => parseInt(x, 10));
  return isFinite(gf) && isFinite(ga) ? gf - ga : 0;
}

function StandingsSection({
  cat,
  rows,
  h,
  a,
  home,
  away,
}: {
  cat: Ev["cat"];
  rows: TableRow[];
  h: string;
  a: string;
  home: Side;
  away: Side;
}) {
  const hr = rows.find((r) => r.id === h);
  const ar = rows.find((r) => r.id === a);
  const idx = rows.flatMap((r, i) => (r.id === h || r.id === a ? [i] : []));
  const show = rows.filter((_, i) => i === 0 || idx.some((j) => Math.abs(i - j) <= 1)).slice(0, 7);
  const hasPts = rows.some((r) => r.pts > 0);
  const maxPts = Math.max(1, ...rows.map((r) => (hasPts ? r.pts : r.w)));

  return (
    <div className="space-y-3">
      {(hr || ar) && (
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              [hr, home, HOME],
              [ar, away, AWAY],
            ] as const
          ).map(([r, s, color], idxCard) =>
            r ? (
              <div key={idxCard} className="rounded-xl border border-line bg-panel2 p-2.5">
                <div className="flex items-center gap-2">
                  <Logo src={s.logo} abbr={s.abbr} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-bold">{s.name}</div>
                    <div className="tnum text-[10.5px] text-mut2">
                      {r.played} игр · {r.w}В–{r.l}П
                    </div>
                  </div>
                  <b className="tnum rounded-lg bg-raise px-2 py-1 text-[13px] font-extrabold">#{r.pos}</b>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raise">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${Math.max(12, ((hasPts ? r.pts : r.w) / maxPts) * 100)}%`, background: color }}
                  />
                </div>
                <div className="tnum mt-2 flex items-baseline justify-between text-[11px]">
                  <span className="text-mut2">
                    {cat === "basketball" && !hasPts ? (
                      <>
                        Побед: <b className="text-fg">{r.played ? Math.round((r.w / r.played) * 100) : 0}%</b>
                      </>
                    ) : (
                      <>
                        Очки: <b className="text-fg">{r.pts}</b>
                      </>
                    )}
                  </span>
                  <span className="text-mut2">
                    Разн:{" "}
                    <b className={goalDiff(r.goals) >= 0 ? "text-ok" : "text-bad"}>
                      {goalDiff(r.goals) > 0 ? `+${goalDiff(r.goals)}` : goalDiff(r.goals)}
                    </b>
                  </span>
                </div>
              </div>
            ) : null,
          )}
        </div>
      )}

      <table className="tnum w-full text-[12px]">
        <thead className="text-[10.5px] uppercase tracking-wider text-mut2">
          <tr>
            <th className="pb-1.5 text-left font-semibold">Клуб</th>
            <th className="w-8 font-semibold">#</th>
            <th className="w-8 font-semibold">И</th>
            <th className="w-8 font-semibold">В</th>
            <th className="w-8 font-semibold">П</th>
            <th className="w-10 font-semibold">{hasPts ? "О" : "%"}</th>
          </tr>
        </thead>
        <tbody>
          {show.map((r) => {
            const me = r.id === h || r.id === a;
            return (
              <tr key={`${r.id}-${r.pos}`} className={`border-t border-line text-center ${me ? "bg-white/[0.04] font-semibold text-fg" : "text-mut"}`}>
                <td className="max-w-0 py-1.5 text-left">
                  <span className="flex items-center gap-2">
                    <Logo src={r.logo} abbr={r.team} size={20} />
                    <span className="truncate">{r.team}</span>
                  </span>
                </td>
                <td className="text-mut2">{r.pos}</td>
                <td>{r.played}</td>
                <td>{r.w}</td>
                <td>{r.l}</td>
                <td className="font-bold text-fg">{hasPts ? r.pts : r.played ? `${Math.round((r.w / r.played) * 100)}%` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RecentMatchList({ games, side, isTennis }: { games: Game[]; side: Side; isTennis: boolean }) {
  if (!games.length) return null;
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-bold">
        <Logo src={side.logo} abbr={side.abbr} size={20} />
        <span className="truncate">{side.name}</span>
      </div>
      <div className="space-y-1">
        {recentGames(games, 5).map((g) => (
          <div key={g.id} className="flex items-center gap-2 rounded-lg bg-panel2 px-2 py-1.5 text-[12px]">
            <FormPill r={gameResult(g)} />
            <span className="min-w-0 flex-1 truncate text-mut">
              {isTennis ? (g.surface ? `${g.surface} · ` : "") : g.home ? "дома · " : "в гостях · "}
              <span className="font-medium text-fg/90">{g.opp}</span>
            </span>
            <b className="tnum shrink-0 text-fg">{g.gf}:{g.ga}</b>
            <span className="tnum shrink-0 text-[10.5px] text-mut2">{fmtDateShort(g.ts)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}


/** Компактный чип ключевого игрока: эмблема клуба, фото, статус (не играет / под вопросом / в строю). */
function PlayerChangeChip({ c, homeLogo, awayLogo, home, away }: { c: PlayerChange; homeLogo?: string | null; awayLogo?: string | null; home: string; away: string }) {
  const out = c.status === "out";
  const back = c.status === "back";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
        out ? "border-bad/40 bg-bad/10" : back ? "border-ok/40 bg-ok/10" : "border-gold/40 bg-gold/10"
      }`}
    >
      {c.side === "h" ? (
        <Logo src={homeLogo} abbr={home} size={16} framed={false} />
      ) : c.side === "a" ? (
        <Logo src={awayLogo} abbr={away} size={16} framed={false} />
      ) : null}
      <Photo src={c.photo} name={c.name} size={22} />
      <span className="max-w-[130px] truncate font-semibold text-fg">{c.name}</span>
      <b className={out ? "shrink-0 text-bad" : back ? "shrink-0 text-ok" : "shrink-0 text-gold"}>
        {out ? "✕ не сыграет" : back ? "✓ в строю" : "? под вопросом"}
      </b>
    </span>
  );
}

const usableTennisPhoto = (ranked: string | null | undefined, logo: string | null | undefined, flag: string | null | undefined) => {
  for (const candidate of [ranked, logo]) {
    if (
      !candidate ||
      candidate.startsWith("data:image/") ||
      candidate.includes("/transparent.png") ||
      candidate.includes("flagcdn.com") ||
      candidate === flag
    )
      continue;
    return candidate;
  }
  return null;
};

export function EventAnalytics({ initial, id }: { initial: { ev: Ev; detail: Detail; ready: boolean }; id: string }) {
  const m = useEventDetails(id, initial);
  const [showAllFactors, setShowAllFactors] = useState(false);
  const [showAllH2H, setShowAllH2H] = useState(false);
  const { snap, isSaved, toggle } = useData();

  const { ev, detail: d } = m;
  const en = d?.enrich ?? null;
  const p = ev.pred;
  const safeColors = d?.colors ?? {
    home: { primary: "#2563eb", secondary: "#93c5fd" },
    away: { primary: "#d97706", secondary: "#fcd34d" },
  };
  const home: Side = { name: ev.home, logo: ev.homeLogo ?? ev.homeFlag ?? null, abbr: ev.homeAbbr };
  const away: Side = { name: ev.away, logo: ev.awayLogo ?? ev.awayFlag ?? null, abbr: ev.awayAbbr };
  const homeMeta: TeamSideMeta = { ...home, colors: safeColors.home };
  const awayMeta: TeamSideMeta = { ...away, colors: safeColors.away };
  const back = ev.kind === "esport" ? "/esports" : "/";
  // Дубли из Flashscore и второго источника не должны съедать места в форме
  // или искажать статистику карточки. Это только представление данных.
  const [gh, ga] = [recentGames(en?.home), recentGames(en?.away)];
  const both = gh.length >= 2 && ga.length >= 2;
  const unit =
    ev.cat === "basketball"
      ? "Очков"
      : ev.cat === "tennis"
        ? "Сетов"
        : ev.cat === "volleyball"
          ? "Партий"
          : ev.cat === "esports"
            ? "Карт"
            : ev.cat === "hockey"
              ? "Шайб"
              : "Голов";

  const cmp = both
    ? (
        [
          [`${unit} за матч`, avg(gh, (x) => x.gf), avg(ga, (x) => x.gf), f1],
          [`${unit} пропущено`, avg(gh, (x) => x.ga), avg(ga, (x) => x.ga), f1],
          ["Средний тотал", avg(gh, (x) => x.gf + x.ga), avg(ga, (x) => x.gf + x.ga), f1],
          ["Доля побед", avg(gh, (x) => +(gameResult(x) === "W")), avg(ga, (x) => +(gameResult(x) === "W")), pct],
        ] as [string, number, number, (n: number) => string][]
      ).map(([label, hv, av, fn]) => ({ label, hv, av, h: fn(hv), a: fn(av) }))
    : [];

  const h2 = recentGames(en?.h2h, 20);
  const wH2 = [
    h2.filter((x) => gameResult(x) === "W").length,
    h2.filter((x) => gameResult(x) === "D").length,
    h2.filter((x) => gameResult(x) === "L").length,
  ];
  const h2AvgTotal = h2.length ? avg(h2, (x) => x.gf + x.ga) : 0;
  const h2OverLine = ev.cat === "football" ? 2.5 : ev.cat === "hockey" ? 4.5 : ev.cat === "basketball" ? 160.5 : 3.5;
  const h2OverPct = h2.length ? Math.round((h2.filter((x) => x.gf + x.ga > h2OverLine).length / h2.length) * 100) : 0;
  const h2BttsPct = h2.length ? Math.round((h2.filter((x) => x.gf >= 1 && x.ga >= 1).length / h2.length) * 100) : 0;

  const losses = d?.losses;
  const impact = en?.impact;
  const sportScoreDataUsed = Boolean(en?.formChecks?.some((check) => check.name.includes("SportScore") && check.status === "ok"));
  const h2hSource =
    ev.source === "SportScore"
      ? "SportScore · архив матчей"
      : sportScoreDataUsed
        ? "Несколько источников · архив матчей"
        : ev.kind === "esport"
          ? ev.source
          : "Flashscore · архив матчей";
  const h2hStatus: SourceCheck["status"] = en ? (en.h2h.length ? "ok" : "empty") : ev.source === "SportScore" ? "empty" : "error";
  const h2hChecks: SourceCheck[] = [{ name: h2hSource, status: h2hStatus }, ...(en?.formChecks ?? [])];
  const formSource =
    ev.source === "SportScore"
      ? "SportScore · форма"
      : sportScoreDataUsed
        ? "Несколько источников · форма"
        : ev.kind === "esport"
          ? `${ev.source} · форма`
          : "Flashscore · форма";
  const formStatus: SourceCheck["status"] = en ? (en.home.length || en.away.length ? "ok" : "empty") : ev.source === "SportScore" ? "empty" : "error";
  const formSourceChecks: SourceCheck[] = [{ name: formSource, status: formStatus }, ...(en?.formChecks ?? [])];
  const Loading = <p className="rounded-xl bg-panel2 px-3 py-4 text-center text-[12px] text-mut">Собираем данные из источников…</p>;
  // Старый localStorage может содержать лидеров без foto, хотя текущий состав
  // уже пришёл с фото. Добираем их здесь же, не ожидая пересчёта модели.
  const leaders = d?.leaders
    ? {
        ...d.leaders,
        home: fillLeaderPhotos(d.leaders.home ?? [], lineupPhotoCandidates(d.lineups?.home)),
        away: fillLeaderPhotos(d.leaders.away ?? [], lineupPhotoCandidates(d.lineups?.away)),
      }
    : null;
  const lmax = leaders ? Math.max(1, ...(leaders.home ?? []).map((x) => x.value), ...(leaders.away ?? []).map((x) => x.value)) : 1;
  const played = ev.state === "in" || ev.state === "post";
  const sportScoreUsed = Boolean(
    ev.source === "SportScore" ||
      ev.fallbackNote?.includes("SportScore") ||
      en?.odds?.source?.name?.includes("SportScore") ||
      en?.sportScoreOdds != null ||
      en?.formChecks?.some((check) => check.name.includes("SportScore") && check.status === "ok") ||
      en?.oddsChecks?.some((check) => check.name.includes("SportScore") && check.status === "ok") ||
      d?.statsSource?.name === "SportScore" ||
      d?.tennis?.source?.name?.includes("SportScore"),
  );
  const on = isSaved(ev.key);
  // The helper uses the already combined line and also supports older/partial
  // cache payloads with a separate SportScore odds field.
  const odds = eventDisplayOdds(en);
  const books = odds?.books ?? [];
  const otBooks = odds?.ot ?? [];
  const dcBooks = odds?.dc ?? [];
  const bttsBooks = odds?.btts ?? [];
  const hcpBooks = odds?.hcps ?? [];
  const marketUnit = (unit?: "sets" | "games" | null) =>
    unit === "games" ? " геймов" : unit === "sets" ? (ev.kind === "esport" ? " карт" : " сетов") : ev.kind === "esport" ? " карт" : "";
  // Основная линия тотала: та, где «больше» и «меньше» почти равны
  const totalBooks = [...(odds?.totals ?? [])].sort((a, b) => Math.abs(1 / a.over - 1 / a.under) - Math.abs(1 / b.over - 1 / b.under));
  const factorDetails = p?.factorDetails ?? [];
  // В этом блоке показываем оценки модели, а не только ставки, прошедшие
  // value-отбор. Поэтому низкий коэффициент не скрывает саму оценку: её процент
  // остаётся видимым, а в главный прогноз и экспрессы такой рынок не попадает.
  const recs = [...(d?.recommendations ?? [])].sort((a, b) => b.p - a.p).slice(0, 4);
  const mainTier = probTier(p?.p ?? 0.56);

  const verdictStatus =
    ev.state === "in"
      ? "Зафиксирован · в лайве не меняется"
      : ev.state === "post"
        ? p?.retro
          ? "Завершён · рассчитан задним числом"
          : p
            ? "Завершён · зафиксирован до старта"
            : "Завершён"
        : "Ожидается · предматчевый расчёт";

  return (
    <article>
      <div className="mb-2 flex items-center justify-between">
        <Link href={back} className="-ml-1 flex h-9 items-center gap-1 px-1 text-[12.5px] font-semibold text-mut hover:text-fg">
          <IconChevron size={14} className="rotate-180" />
          Все матчи
        </Link>
        <button
          onClick={() => toggle(ev)}
          aria-pressed={on}
          className={`flex h-9 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-semibold ${on ? "text-gold" : "text-mut hover:text-fg"}`}
        >
          <IconBookmark size={15} filled={on} />
          {on ? "Сохранено" : "Сохранить"}
        </button>
      </div>

      {/* Шапка события */}
      <Card className="mb-3 p-3.5 md:p-5">
        <div className="flex items-center gap-2 text-[12px] text-mut">
          <CatIcon cat={ev.cat} size={15} />
          <span className="min-w-0 flex-1 truncate">
            {ev.league}
            {ev.country && ev.kind === "sport" ? ` · ${ev.country}` : ""}
            {ev.bo ? ` · Bo${ev.bo}` : ""}
          </span>
          <span className="tnum shrink-0">
            {fmtDay(ev.ts)}, {fmtTime(ev.ts)} МСК
          </span>
        </div>

        <div className="mx-auto mt-3 grid max-w-[660px] grid-cols-[1fr_auto_1fr] items-start gap-2">
          {(
            [
              [homeMeta, ev.homeFlag, ev.homeCountry, gh, 0],
              [awayMeta, ev.awayFlag, ev.awayCountry, ga, 1],
            ] as const
          ).map(([s, flag, country, gList, i]) => (
            <div key={i} className={`flex flex-col items-center gap-1.5 text-center ${i ? "order-3" : ""}`}>
              <div className="relative">
                <Logo src={s.logo} abbr={s.abbr} size={68} tint={s.colors.primary} />
                {ev.kind === "sport" && ev.cat !== "tennis" && (
                  <span className="absolute -bottom-1 -right-1">
                    <JerseyBadge cat={ev.cat} colors={s.colors} abbr={s.abbr} size={22} />
                  </span>
                )}
              </div>
              <h1 className="mt-0.5 flex items-center justify-center gap-1.5 text-[14.5px] font-bold leading-tight">
                {flag && flag !== s.logo && <Flag src={flag} title={country} />}
                <span>{s.name}</span>
              </h1>
              {ev.cat === "tennis" && ev.ranks && (
                <span className="tnum rounded-md bg-sky/12 px-2 py-0.5 text-[11.5px] font-bold text-sky">{rankLong(ev.ranks.tour, i ? ev.ranks.a : ev.ranks.h)}</span>
              )}
              <Dots g={gList} />
            </div>
          ))}

          <div className="order-2 min-w-[98px] pt-2 text-center">
            {played && ev.hs != null ? (
              <div className="tnum text-[34px] font-extrabold leading-none">
                {ev.hs}
                <span className="text-mut2">:</span>
                {ev.as}
              </div>
            ) : (
              <div className="tnum text-[26px] font-extrabold leading-none">VS</div>
            )}
            <div className={`mt-2 inline-flex items-center gap-1.5 text-[12px] font-semibold ${ev.state === "in" ? "text-bad" : "text-mut2"}`}>
              {ev.state === "in" ? (
                <>
                  <LiveDot /> {ev.status}
                </>
              ) : ev.state === "post" ? (
                ev.status
              ) : (
                `${fmtTime(ev.ts)} МСК`
              )}
            </div>
            {ev.periods && played && (
              <div className="tnum mt-1 text-[11.5px] text-mut2">{ev.periods.map((x) => `${x[0]}:${x[1]}`).join("  ")}</div>
            )}
          </div>
        </div>
      </Card>

      <div className="gap-3 lg:columns-2">
        {/* 1. АНАЛИТИЧЕСКИЙ ВЕРДИКТ */}
        <Block
          sub="Аналитический вердикт"
          title={verdictStatus}
          hint={p ? <Status s={p.status} live={ev.state === "in"} /> : undefined}
        >
          {p ? (
            <>
              <div className={`rounded-xl border p-3 ${mainTier.pillCls}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className={`text-[10.5px] font-bold uppercase tracking-wide ${mainTier.textCls}`}>
                      {mainTier.label} · главный выбор модели
                    </div>
                    <div className="mt-0.5 text-[17px] font-extrabold leading-tight text-fg">
                      <span className={`mr-1 ${mainTier.textCls}`}>★</span>
                      {p.label}
                      {p.superseded?.length ? (
                        <span className="ml-2 align-middle rounded-md bg-gold/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-gold">обновлён</span>
                      ) : null}
                    </div>
                  </div>
                  {p.modelName && (
                    <span className="shrink-0 rounded-md bg-ink/70 px-2 py-0.5 text-[10px] font-semibold text-mut">
                      {p.modelName}
                    </span>
                  )}
                </div>

                <div className="mt-3 grid grid-cols-4 gap-2">
                  <div>
                    <div className={`tnum text-[19px] font-extrabold leading-none ${mainTier.textCls}`}>{pct(p.p)}</div>
                    <div className="mt-1 text-[10.5px] text-mut">Вероятность</div>
                  </div>
                  <div>
                    <div className="tnum text-[19px] font-extrabold leading-none text-fg">{coefText(p.odds, p.fair) ?? "—"}</div>
                    <div className="mt-1 truncate text-[10.5px] text-mut">{coefText(p.odds, p.fair) ? (p.odds ? `Кф ${p.book}` : "Кф модели") : "Кф ниже 1.20 не показываем"}</div>
                  </div>
                  <div>
                    <div className={`tnum text-[19px] font-extrabold leading-none ${(p.edge ?? 0) >= 0.03 ? "text-ok" : "text-fg"}`}>
                      {p.edge != null ? `${p.edge >= 0 ? "+" : ""}${(p.edge * 100).toFixed(1)}%` : "—"}
                    </div>
                    <div className="mt-1 text-[10.5px] text-mut">Edge / перевес</div>
                  </div>
                  <div>
                    <div className="tnum text-[19px] font-extrabold leading-none text-sky">{p.score ? p.score.join(":") : "—"}</div>
                    <div className="mt-1 text-[10.5px] text-mut">Прогноз счёта</div>
                  </div>
                </div>
              </div>

              <OddsMovement
                pick={p}
                home={ev.home}
                away={ev.away}
                odds={odds}
                probabilities={p.winP ?? d?.probs ?? null}
                line={ev.line}
                homeLogo={home.logo}
                awayLogo={away.logo}
                homeAbbr={ev.homeAbbr}
                awayAbbr={ev.awayAbbr}
                homePhoto={ev.cat === "tennis" ? usableTennisPhoto(ev.ranks?.img?.[0], ev.homeLogo, ev.homeFlag) : null}
                awayPhoto={ev.cat === "tennis" ? usableTennisPhoto(ev.ranks?.img?.[1], ev.awayLogo, ev.awayFlag) : null}
                tennis={ev.cat === "tennis"}
              />
              {p.uncertain && (
                <div className="mt-2.5 rounded-xl border border-gold/35 bg-gold/10 px-2.5 py-2 text-[11.5px] leading-snug text-fg/90">
                  <b className="text-gold">Много потерь в составе.</b> Ротация непредсказуема, поэтому уверенность снижена, а ставка отбирается только при перевесе от 4%.
                </div>
              )}
              {(impact?.late ?? 0) !== 0 && ev.state === "pre" && (
                <div className="mt-2.5 rounded-xl border border-gold/35 bg-gold/10 px-2.5 py-2 text-[11.5px] leading-snug text-fg/90">
                  <b className="text-gold">Поздняя новость о составе.</b> Линия букмекера могла её ещё не учесть, прогноз пересчитан.
                </div>
              )}
              {p.superseded?.[0]?.changes?.length ? (
                <div className="mt-2.5 rounded-xl border border-gold/35 bg-gold/10 px-2.5 py-2">
                  <div className="text-[10.5px] font-bold uppercase tracking-wide text-gold">⚡ Важные изменения состава</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {p.superseded[0].changes!.map((c) => (
                      <PlayerChangeChip key={c.name} c={c} homeLogo={ev.homeLogo} awayLogo={ev.awayLogo} home={ev.home} away={ev.away} />
                    ))}
                  </div>
                </div>
              ) : null}
              {p.superseded?.map((x) => (
                <div key={x.at} className="mt-2.5 rounded-xl border border-line bg-panel2 px-2.5 py-2 text-[11.5px] leading-snug text-mut2">
                  <b className="text-mut">Архивный прогноз</b> ({fmtDay(x.at)}, {fmtTime(x.at)}): <s>{x.label}</s>, {pct(x.p)}
                  {x.odds ? `, кф ${x.odds.toFixed(2)}` : ""}. {x.reason}
                </div>
              ))}

              {d?.probs && (
                <div className="mt-3 space-y-2 rounded-xl bg-panel2 p-2.5">
                  <div className="text-[11px] font-semibold text-mut">Распределение вероятностей исхода</div>
                  <Outcome p={d.probs} home={home} away={away} />
                  {d.noVigProbs && (
                    <div className="pt-1">
                      <div className="mb-1 flex justify-between text-[10.5px] text-mut2">
                        <span>Линия без маржи ({d.noVigProbs.book})</span>
                        <span className="tnum">
                          П1 {pct(d.noVigProbs.h)}
                          {d.noVigProbs.d != null ? ` · Х ${pct(d.noVigProbs.d)}` : ""} · П2 {pct(d.noVigProbs.a)}
                        </span>
                      </div>
                      <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full opacity-75">
                        <div style={{ width: `${d.noVigProbs.h * 100}%`, background: HOME }} />
                        {d.noVigProbs.d != null && <div style={{ width: `${d.noVigProbs.d * 100}%`, background: "#64748b" }} />}
                        <div style={{ width: `${d.noVigProbs.a * 100}%`, background: AWAY }} />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {d?.liveProb && (
                <div className="mt-2.5 rounded-xl border border-bad/25 bg-bad/10 px-2.5 py-2 text-[11.5px]">
                  <div className="flex items-center gap-1.5 font-bold text-fg">
                    <LiveDot /> {d.liveProb.note}
                  </div>
                  <div className="tnum mt-1 text-mut">
                    Live-шансы: П1 <b className="text-fg">{pct(d.liveProb.h)}</b>
                    {d.liveProb.d != null ? (
                      <>
                        {" "}
                        · Х <b className="text-fg">{pct(d.liveProb.d)}</b>
                      </>
                    ) : null}{" "}
                    · П2 <b className="text-fg">{pct(d.liveProb.a)}</b>
                  </div>
                </div>
              )}

              <p className="mt-2.5 text-[12.5px] leading-relaxed text-fg/90">{p.verdict ?? p.why}</p>

              <div className="mt-2 flex flex-wrap gap-1">
                {(p.factors ?? []).map((x) => (
                  <span key={x} className="tnum rounded-md border border-line bg-panel2 px-2 py-0.5 text-[11px] font-medium text-mut">
                    {x}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <NoDataBox
              title={ev.noCalcNote ? "Прогноз пока недоступен" : "Недостаточно предматчевых данных для вердикта"}
              note={ev.noCalcNote}
              checks={h2hChecks}
            />
          )}
        </Block>

        {/* 2. РЕКОМЕНДАЦИИ МОДЕЛИ И ОЦЕНКА РЫНКОВ (зелёный / оранжевый / красный) */}
        <Block sub="Рекомендации модели" title="Оценка рынков по шансу захода" hint={recs.length ? `${recs.length} рынка` : undefined}>
          <div className="mb-2.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
            <span className="inline-flex items-center gap-1 rounded-md bg-ok/12 px-1.5 py-0.5 font-semibold text-ok">● ≥75% макс. шанс</span>
            <span className="inline-flex items-center gap-1 rounded-md bg-away/12 px-1.5 py-0.5 font-semibold text-away">● 60–74% средний</span>
            <span className="inline-flex items-center gap-1 rounded-md bg-bad/12 px-1.5 py-0.5 font-semibold text-bad">● &lt;60% низкий</span>
            <span className="text-mut2">проценты — наша оценка модели, не гарантия</span>
          </div>

          {recs.length > 0 ? (
            <>
              <div className="space-y-1.5">
                {recs.map((r) => {
                  const rt = probTier(r.p);
                  const decided = r.status === "won" || r.status === "lost" || r.status === "void";
                  return (
                    <div
                      key={`${r.market}-${r.sel}-${r.line}-${r.unit ?? ""}`}
                      className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-[12px] ${rt.pillCls} ${decided ? "opacity-90" : ""}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="break-words font-bold leading-snug text-fg">
                          <span className={`mr-1 ${rt.textCls}`}>●</span>
                          {r.label}
                        </div>
                        <div className="tnum text-[10.5px] text-mut">
                          {coefText(r.odds, r.fair) ? (r.odds ? `${r.book}: кф ${r.odds.toFixed(2)}` : `Модельный кф ${r.fair.toFixed(2)}`) : "только оценка модели"}
                          {r.edge != null ? ` · edge ${r.edge >= 0 ? "+" : ""}${(r.edge * 100).toFixed(1)}%` : ""}
                        </div>
                      </div>
                      <b className={`tnum shrink-0 text-[14px] font-extrabold ${rt.textCls}`}>{pct(r.p)}</b>
                      {r.status === "won" ? (
                        <span className="inline-flex shrink-0 items-center rounded-md bg-ok/20 px-2 py-1 text-[11px] font-extrabold text-ok border border-ok/40">✓ зашло</span>
                      ) : r.status === "lost" ? (
                        <span className="inline-flex shrink-0 items-center rounded-md bg-bad/20 px-2 py-1 text-[11px] font-extrabold text-bad border border-bad/40">✗ мимо</span>
                      ) : r.status === "void" ? (
                        <span className="inline-flex shrink-0 items-center rounded-md bg-raise px-2 py-1 text-[11px] font-bold text-mut border border-line">↺ возврат</span>
                      ) : (
                        <Status s={r.status} live={ev.state === "in"} />
                      )}
                    </div>
                  );
                })}
              </div>

              {factorDetails.length > 0 && (
                <div className="mt-2.5 border-t border-line pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAllFactors(!showAllFactors)}
                    aria-expanded={showAllFactors}
                    className="flex w-full items-center justify-between text-[12px] font-semibold text-mut hover:text-fg"
                  >
                    <span>Все факторы расчёта · {factorDetails.length}</span>
                    <IconChevron size={14} className={showAllFactors ? "rotate-90" : ""} />
                  </button>
                  {showAllFactors && (
                    <div className="mt-2 space-y-1.5">
                      {factorDetails.map((f) => (
                        <div key={f.name} className="rounded-lg bg-panel2 px-2.5 py-1.5 text-[11.5px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-fg/90">{f.name}</span>
                            <span className="tnum text-[10.5px] text-lime">{f.impact}</span>
                          </div>
                          <div className="tnum mt-0.5 text-[11px] text-mut2">{f.value}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <NoDataBox title="Рынки ещё рассчитываются" note={ev.noCalcNote} checks={en?.oddsChecks} />
          )}
        </Block>

        {/* ГРАФИК ОТДЫХА И СВЕЖЕСТИ КОМАНД */}
        <Block sub="Календарь и восстановление" title="Дни отдыха команд с последнего матча">
          <RestSection rest={d?.rest} home={home} away={away} />
        </Block>

        {/* 3. ЛИНИЯ БУКМЕКЕРА / ОЦЕНКА МОДЕЛИ */}
        <Block
          sub="Котировки и маржа"
          title="Линия букмекера / оценка модели"
          source={odds?.source}
        >
          {books.length > 0 || otBooks.length > 0 || dcBooks.length > 0 || bttsBooks.length > 0 || totalBooks.length > 0 || hcpBooks.length > 0 ? (
            <div className="space-y-2">
              {books.slice(0, 4).map((b) => {
                const margin = (1 / b.h + (b.d ? 1 / b.d : 0) + 1 / b.a - 1) * 100;
                const nv = b.d ? [1 / b.h, 1 / b.d, 1 / b.a] : [1 / b.h, 1 / b.a];
                const nvSum = nv.reduce((s, v) => s + v, 0);
                return (
                  <div key={`${b.book}:${b.d ? "3" : "2"}`} className="rounded-xl bg-panel2 p-2.5 text-[12px]">
                    <div className="mb-1.5 flex items-center justify-between">
                      <b className="text-fg">{b.book}</b>
                      <span className="tnum text-[10.5px] text-mut2">
                        маржа {margin.toFixed(1)}% · no-vig П1 {Math.round((nv[0] / nvSum) * 100)}%
                      </span>
                    </div>
                    <div className={`tnum grid gap-1.5 ${b.d ? "grid-cols-3" : "grid-cols-2"}`}>
                      {(
                        [
                          ["П1", b.h, b.openH, d?.probs?.h],
                          ...(b.d ? [["Х", b.d, b.openD, d?.probs?.d] as const] : []),
                          ["П2", b.a, b.openA, d?.probs?.a],
                        ] as const
                      ).map(([k, val, opn, pm]) => {
                        const evItem = pm != null && val ? pm * val - 1 : null;
                        return (
                          <div key={k} className="rounded-lg border border-line bg-panel px-2 py-1.5">
                            <div className="flex items-baseline justify-between">
                              <span className="text-mut2">{k}</span>
                              <b className="text-[13px]">{Number(val).toFixed(2)}</b>
                            </div>
                            <div className="mt-0.5 flex justify-between text-[10px] text-mut2">
                              <span>{opn && opn !== val ? `откр. ${Number(opn).toFixed(2)}` : "линия"}</span>
                              {evItem != null && (
                                <span className={evItem >= 0.03 ? "font-semibold text-lime" : ""}>
                                  EV {evItem >= 0 ? "+" : ""}
                                  {(evItem * 100).toFixed(0)}%
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {books.length === 0 &&
                otBooks.slice(0, 2).map((b) => (
                  <div key={b.book} className="tnum flex items-center justify-between rounded-xl bg-panel2 px-2.5 py-2 text-[12px]">
                    <span className="text-mut">Победа с ОТ ({b.book})</span>
                    <span className="flex gap-2">
                      <span className="rounded bg-panel px-2 py-0.5">
                        П1 <b>{b.h.toFixed(2)}</b>
                      </span>
                      <span className="rounded bg-panel px-2 py-0.5">
                        П2 <b>{b.a.toFixed(2)}</b>
                      </span>
                    </span>
                  </div>
                ))}

              {bttsBooks.length > 0 && (
                <div className="tnum flex items-center justify-between rounded-xl bg-panel2 px-2.5 py-2 text-[12px]">
                  <span className="text-mut">Обе забьют ({bttsBooks[0].book})</span>
                  <span className="flex gap-2">
                    <span className="rounded bg-panel px-2 py-0.5">
                      Да <b>{bttsBooks[0].yes.toFixed(2)}</b>
                    </span>
                    <span className="rounded bg-panel px-2 py-0.5">
                      Нет <b>{bttsBooks[0].no.toFixed(2)}</b>
                    </span>
                  </span>
                </div>
              )}

              {totalBooks.slice(0, 4).map((t) => (
                <div key={`${t.book}:${t.unit ?? ""}:${t.line}`} className="tnum flex items-center justify-between rounded-xl bg-panel2 px-2.5 py-2 text-[12px]">
                  <span className="text-mut">
                    Тотал {t.line}{marketUnit(t.unit)} ({t.book})
                  </span>
                  <span className="flex gap-2">
                    <span className="rounded bg-panel px-2 py-0.5">
                      ТБ <b>{t.over.toFixed(2)}</b>
                    </span>
                    <span className="rounded bg-panel px-2 py-0.5">
                      ТМ <b>{t.under.toFixed(2)}</b>
                    </span>
                  </span>
                </div>
              ))}

              {dcBooks.slice(0, 2).map((d) => (
                <div key={`${d.book}:${d.hx}`} className="tnum flex items-center justify-between rounded-xl bg-panel2 px-2.5 py-2 text-[12px]">
                  <span className="text-mut">Двойной шанс ({d.book})</span>
                  <span className="flex gap-2">
                    <span className="rounded bg-panel px-2 py-0.5">1X <b>{d.hx.toFixed(2)}</b></span>
                    <span className="rounded bg-panel px-2 py-0.5">X2 <b>{d.xa.toFixed(2)}</b></span>
                  </span>
                </div>
              ))}

              {hcpBooks.slice(0, 4).map((h) => (
                <div key={`${h.book}:${h.unit ?? ""}:${h.line}`} className="tnum flex items-center justify-between rounded-xl bg-panel2 px-2.5 py-2 text-[12px]">
                  <span className="text-mut">
                    Фора {h.line > 0 ? "+" : ""}{h.line}{marketUnit(h.unit)} ({h.book})
                  </span>
                  <span className="flex gap-2">
                    <span className="rounded bg-panel px-2 py-0.5">П1 <b>{h.h.toFixed(2)}</b></span>
                    <span className="rounded bg-panel px-2 py-0.5">П2 <b>{h.a.toFixed(2)}</b></span>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <NoDataBox
              title={ev.noCalcNote ? "Линия загружена, но прогноза пока нет" : "Букмекерская котировка не опубликована — в расчёте использована собственная линия модели"}
              note={ev.noCalcNote ?? (
                d?.probs
                  ? `Справедливые кф модели: ${
                      [
                        ["П1", d.probs.h] as const,
                        ...(d.probs.d ? [["Х", d.probs.d] as const] : []),
                        ["П2", d.probs.a] as const,
                      ]
                        .map(([n, p]) => [n, 1 / Math.max(0.05, p)] as const)
                        .filter(([, c]) => c >= 1.2)
                        .map(([n, c]) => `${n} ${c.toFixed(2)}`)
                        .join(" · ") || "все исходы ниже 1.20 — такие коэффициенты не показываем"
                    }`
                  : undefined
              )}
              checks={en?.oddsChecks}
            />
          )}
        </Block>

        {/* 3а. СПЕЦИАЛЬНЫЕ РЫНКИ: угловые, карточки, фолы, обе забьют */}
        {ev.cat === "football" && d?.corners && (d.corners.lines.length > 0 || d.corners.missing.length > 0) && (
          <Block
            sub="Специальные рынки"
            title="Угловые, карточки, фолы, обе забьют"
            source={d.corners.source ?? undefined}
            hint={d.corners.lines.length ? `${d.corners.lines.length} линий` : undefined}
          >
            {d.corners.lines.length > 0 && (
              <div className="space-y-1.5">
                {d.corners.lines.slice(0, 14).map((l) => (
                  <div key={`${l.kind}-${l.label}-${l.sel}-${l.line}`} className="flex items-center gap-2 rounded-xl border border-line bg-panel2 px-2.5 py-2 text-[12px]">
                    <div className="min-w-0 flex-1">
                      <div className="break-words font-bold leading-snug text-fg">
                        {l.label}
                        {l.label === "Обе забьют"
                          ? l.sel === "yes"
                            ? " · да"
                            : " · нет"
                          : ` · ${l.sel === "over" ? "больше" : l.sel === "under" ? "меньше" : l.sel === "1" ? "хозяева" : l.sel === "2" ? "гости" : l.sel} ${Math.abs(l.line)}`}
                      </div>
                      <div className="tnum text-[10.5px] text-mut">
                        {l.odds != null ? `${l.book ?? "букмекер"}: кф ${l.odds.toFixed(2)}` : `кф модели ${l.p != null ? (1 / l.p).toFixed(2) : "—"}`}
                        {l.noVigP != null ? ` · без маржи ${pct(l.noVigP)}` : ""}
                        {l.n ? ` · по ${l.n} матч.` : ""}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tnum text-[15px] font-extrabold leading-none text-fg">{l.p != null ? pct(l.p) : "—"}</div>
                      <div className="text-[10px] text-mut">наша оценка</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`tnum text-[12px] font-bold leading-none ${(l.edge ?? 0) >= 0.03 ? "text-ok" : "text-mut2"}`}>
                        {l.edge != null ? `${l.edge >= 0 ? "+" : ""}${(l.edge * 100).toFixed(1)}%` : "—"}
                      </div>
                      <div className="text-[10px] text-mut">{l.edge != null ? "edge" : "нет линии"}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`tnum text-[12px] font-bold leading-none ${(l.ev ?? 0) >= 0.03 ? "text-ok" : "text-mut2"}`}>
                        {l.ev != null ? `${l.ev >= 0 ? "+" : ""}${(l.ev * 100).toFixed(1)}%` : "—"}
                      </div>
                      <div className="text-[10px] text-mut">EV</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {/* По каждому рынку без линии пишем прямо, какой именно недоступен */}
            {d.corners.missing.map((m) => (
              <div key={m} className="mt-1.5 rounded-xl bg-panel2 px-2.5 py-2 text-[12px] text-mut">
                {m}
              </div>
            ))}
            <div className="mt-2 text-[10.5px] text-mut2">
              {d.corners.avg.n ? `Угловые в среднем по ${d.corners.avg.n} матч.: ${ev.home} — ${d.corners.avg.home ?? "—"}, ${ev.away} — ${d.corners.avg.away ?? "—"}. ` : ""}
              {d.corners.cards.n ? `Карточки: ${ev.home} — ${d.corners.cards.home ?? "—"}, ${ev.away} — ${d.corners.cards.away ?? "—"}. ` : ""}
              {d.corners.note}
            </div>
          </Block>
        )}

        {/* 4. ТУРНИРНАЯ ТАБЛИЦА / ПРОФИЛЬ ТЕННИСА */}
        {ev.cat === "tennis" ? (
          <Block sub="Рейтинг и покрытие" title={`Профиль ${d?.tennis?.tour ?? "ATP/WTA"} · ${d?.tennis?.surface ?? "Хард"}`} source={d?.tennis?.source}>
            {d?.tennis ? (
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    [home, d.tennis.home, HOME],
                    [away, d.tennis.away, AWAY],
                  ] as const
                ).map(([s, prof, col], idxP) => (
                  <div key={idxP} className="rounded-xl border border-line bg-panel2 p-2.5">
                    <div className="flex items-center gap-2">
                      <Logo src={s.logo} abbr={s.abbr} size={26} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-bold">{s.name}</div>
                        <div className="flex items-center gap-1 text-[10.5px] text-mut2">
                          {prof.flag !== s.logo && <Flag src={prof.flag} title={prof.country} />}
                          <span className="truncate">{prof.country ?? d.tennis!.tour}</span>
                        </div>
                      </div>
                      <b className="tnum rounded-lg bg-raise px-2 py-0.5 text-[12.5px] font-extrabold">
                        {prof.rank ? `№${prof.rank}` : "б/р"}
                      </b>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raise">
                      <div className="h-full rounded-full" style={{ width: `${prof.winPct}%`, background: col }} />
                    </div>
                    <div className="tnum mt-2 space-y-0.5 text-[11px] text-mut">
                      {prof.points != null && (
                        <div>
                          Очки {d.tennis!.tour}: <b className="text-fg">{prof.points}</b>
                        </div>
                      )}
                      <div>
                        Форма: <b className="text-fg">{prof.seasonWL}</b> ({prof.winPct}%)
                      </div>
                      <div>
                        На покрытии: <b className="text-fg">{prof.surfaceWL}</b>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <NoDataBox title="Профиль игроков собирается" />
            )}
          </Block>
        ) : (
          <Block
            sub="Турнирная таблица"
            title="Положение команд"
            hint={d?.table ? `${d.table.rows.length} клубов` : undefined}
            source={d?.table?.source}
          >
            {d?.table ? (
              <StandingsSection cat={ev.cat} rows={d.table.rows} h={d.table.homeId} a={d.table.awayId} home={home} away={away} />
            ) : (
              <NoDataBox
                title="Турнирная таблица для данного этапа не ведётся"
                note="Кубковый плей-офф, выставочный турнир или сетка на выбывание."
                checks={d?.tableChecks}
              />
            )}
          </Block>
        )}

        {/* 5. H2H ДО 20 МАТЧЕЙ */}
        <Block
          sub="Личные встречи"
          title={`H2H · ${h2.length}/20`}
          hint={h2.length > 0 && h2.length < 5 ? "мало данных" : h2.length >= 20 ? "полная выборка" : undefined}
        >
          {h2.length > 0 ? (
            <div>
              <div className="tnum flex items-center gap-2">
                <Logo src={home.logo} abbr={home.abbr} size={24} />
                <div className="flex h-6 flex-1 gap-0.5 overflow-hidden rounded-lg text-center text-[12px] font-bold leading-6 text-ink">
                  {wH2[0] > 0 && <div style={{ flex: wH2[0], background: HOME }}>{wH2[0]}</div>}
                  {wH2[1] > 0 && (
                    <div className="bg-slate-400" style={{ flex: wH2[1] }}>
                      {wH2[1]}
                    </div>
                  )}
                  {wH2[2] > 0 && <div style={{ flex: wH2[2], background: AWAY }}>{wH2[2]}</div>}
                </div>
                <Logo src={away.logo} abbr={away.abbr} size={24} />
              </div>

              <div className="tnum mt-2 grid grid-cols-3 gap-1.5 rounded-xl bg-panel2 p-2 text-center text-[11px]">
                <div>
                  <div className="text-[13px] font-bold text-fg">{f1(h2AvgTotal)}</div>
                  <div className="text-mut2">Ср. тотал</div>
                </div>
                <div>
                  <div className="text-[13px] font-bold text-lime">{h2OverPct}%</div>
                  <div className="text-mut2">ТБ {h2OverLine}</div>
                </div>
                <div>
                  <div className="text-[13px] font-bold text-sky">
                    {ev.cat === "football" ? `${h2BttsPct}%` : `${Math.round((wH2[0] / h2.length) * 100)}%`}
                  </div>
                  <div className="text-mut2">{ev.cat === "football" ? "Обе забили" : `Побед ${ev.homeAbbr}`}</div>
                </div>
              </div>

              <div className="mt-2.5 space-y-1">
                {(showAllH2H ? h2 : h2.slice(0, 6)).map((x) => {
                  const view = h2hView(x, home.logo, away.logo);
                  const [leftLogo, rightLogo] = view.logos;
                  const [leftName, rightName] = x.home ? [home.name, away.name] : [away.name, home.name];
                  const [leftAbbr, rightAbbr] = x.home ? [home.abbr, away.abbr] : [away.abbr, home.abbr];
                  const result = view.result;
                  const scoreTone =
                    result === "D"
                      ? "text-mut"
                      : result === "W"
                        ? x.home
                          ? "text-home"
                          : "text-away"
                        : x.home
                          ? "text-away"
                          : "text-home";
                  return (
                    <div key={x.id} className="flex items-center gap-2 rounded-lg bg-panel2 px-2.5 py-1.5 text-[11.5px]">
                      <span className="tnum w-14 shrink-0 text-[10.5px] text-mut2">{fmtDateShort(x.ts)}</span>
                      <span className="min-w-0 flex-1 truncate text-mut">
                        {x.league || ev.league}
                        {x.surface ? ` · ${x.surface}` : ""}
                      </span>
                      {/* В H2H всегда показываем обе эмблемы: ничья — тоже строка,
                          а не пропущенный ряд. Порядок совпадает со счётом. */}
                      <span className="flex shrink-0 items-center gap-1" aria-label={`${leftName} — ${rightName}`}>
                        <Logo src={leftLogo} abbr={leftAbbr} size={16} framed={false} />
                        <Logo src={rightLogo} abbr={rightAbbr} size={16} framed={false} />
                      </span>
                      <b className={`tnum w-11 text-right font-bold ${scoreTone}`}>
                        {view.score[0]}:{view.score[1]}
                      </b>
                    </div>
                  );
                })}
              </div>

              {h2.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllH2H(!showAllH2H)}
                  className="mt-2 w-full rounded-lg border border-line bg-panel2 py-1.5 text-[11.5px] font-semibold text-mut hover:text-fg"
                >
                  {showAllH2H ? "Свернуть список H2H" : `Показать все ${h2.length} личных встреч`}
                </button>
              )}
              <Checks list={h2hChecks} className="mt-2" />
            </div>
          ) : (
            <NoDataBox title="Личных встреч в архиве не найдено" checks={h2hChecks} />
          )}
        </Block>

        {/* 6. ФОРМА КОМАНД + ГРАФИК */}
        <Block sub="Форма команд" title="Последние матчи и график результативности" hint="вверх забито · вниз пропущено">
          {gh.length > 0 || ga.length > 0 ? (
            <>
              <div className="space-y-4">
                <FormBars games={gh} side={home} color={HOME} />
                <FormBars games={ga} side={away} color={AWAY} />
                <div className="grid gap-3 pt-1 sm:grid-cols-2">
                  <RecentMatchList games={gh} side={home} isTennis={ev.cat === "tennis"} />
                  <RecentMatchList games={ga} side={away} isTennis={ev.cat === "tennis"} />
                </div>
              </div>
              <Checks list={formSourceChecks} className="mt-2" />
            </>
          ) : (
            <NoDataBox title="История последних матчей не найдена" checks={formSourceChecks} />
          )}
        </Block>

        {cmp.length > 0 && (
          <Block sub="Статистический профиль" title="Сравнение команд" hint={`выборка ${gh.length} / ${ga.length} игр`}>
            <div className="mb-2 flex justify-between">
              <Logo src={home.logo} abbr={home.abbr} size={26} />
              <Logo src={away.logo} abbr={away.abbr} size={26} />
            </div>
            <Compare rows={cmp} />
          </Block>
        )}

        {d?.matrix && both && (
          <Block sub="Точный счёт" title="Матрица вероятностей счёта, %" hint={ev.cat === "football" ? "Dixon-Coles" : "Negative Binomial"}>
            <ScoreMap m={d.matrix} home={home} away={away} />
          </Block>
        )}

        {(d?.stats?.length ?? 0) > 0 && (
          <Block
            sub="Протокол игры"
            title="Статистика матча"
            source={d.statsSource ?? { name: ev.source === "SportScore" ? "SportScore" : "Flashscore", status: ev.source === "SportScore" ? "fallback" : "ok" }}
          >
            <Compare rows={d.stats} />
          </Block>
        )}

        {(d?.incidents?.length ?? 0) > 0 && (
          <Block sub="События по минутам" title="Ход матча">
            <div className="space-y-1">
              {d.incidents.map((x, i) => (
                <div key={i} className={`flex items-center gap-2 text-[12.5px] ${x.side === 2 ? "flex-row-reverse text-right" : ""}`}>
                  <span className="tnum w-11 shrink-0 text-mut2">{x.min}</span>
                  <Logo src={x.side === 1 ? home.logo : away.logo} abbr="" size={18} framed={false} />
                  <span className="min-w-0 truncate">
                    <b>{x.name}</b> <span className="text-[11.5px] text-mut2">{x.type}</span>
                  </span>
                </div>
              ))}
            </div>
          </Block>
        )}

        {/* 7. ТРАВМЫ И ПОТЕРИ */}
        {ev.kind === "sport" && (
          <Block sub="Кадровая ситуация" title={losses && !losses.official ? "Вероятные потери" : "Травмы и потери"}>
            {!losses ? (
              m.ready ? <NoDataBox title="Официальный список травм не опубликован" checks={en?.injuryChecks} /> : Loading
            ) : (
              <>
                {!losses.official && (
                  <p className="mb-2.5 text-[11.5px] leading-snug text-mut">
                    Официальный список травм не опубликован.{" "}
                    {(losses.judged?.home || losses.judged?.away) && losses.games > 0 && (ev.cat === "tennis" ? `Показаны снятия за последние 60 дней.` : `Ниже игроки, пропустившие последние матчи (проверено ${losses.games}).`)}{" "}
                    {(losses.judged?.home || losses.judged?.away) && <span className="text-gold">Прогноз модели, не официальный протокол.</span>}
                  </p>
                )}
                {losses.home.length + losses.away.length > 0 || losses.official ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <InjuriesCol list={losses.home} side={home} official={losses.official} judged={Boolean(losses.judged?.home)} impact={impact?.home} tennis={ev.cat === "tennis"} />
                    <InjuriesCol list={losses.away} side={away} official={losses.official} judged={Boolean(losses.judged?.away)} impact={impact?.away} tennis={ev.cat === "tennis"} />
                  </div>
                ) : (
                  <p className="rounded-xl bg-panel2 px-3 py-2.5 text-[12px] text-mut">
                    {ev.cat === "tennis"
                      ? "За последние 60 дней снятий у игроков нет."
                      : losses.judged?.home && losses.judged?.away
                        ? "По протоколам последних матчей пропусков у постоянных игроков нет."
                        : "Полных заявок последних матчей по этому турниру источники не отдают: о пропусках судить не по чему, и в прогнозе они не учтены."}
                  </p>
                )}
                {impact && (impact.home.pp < 0 || impact.away.pp < 0) && (
                  <div className="tnum mt-2.5 rounded-xl border border-line bg-panel2 px-2.5 py-2 text-[11.5px] leading-relaxed text-mut">
                    <b className="text-fg">Учтено в прогнозе.</b> {home.abbr}: {sg(impact.home.pp)} п.п., атака {sg(impact.home.off)}, пропустит {sg(impact.home.def)}. {away.abbr}: {sg(impact.away.pp)} п.п., атака {sg(impact.away.off)}, пропустит {sg(impact.away.def)}.
                  </div>
                )}
                <Checks list={losses.checks} />
              </>
            )}
          </Block>
        )}

        {/* 8. ЛИДЕРЫ КОМАНД */}
        <Block sub={ev.cat === "tennis" ? "Форма игроков" : "Лидеры команд"} title={ev.cat === "tennis" ? "Победы и баланс сетов" : "Топ-3 игрока каждой команды"} hint={leaders?.label}>
          {leaders && ((leaders.home?.length ?? 0) > 0 || (leaders.away?.length ?? 0) > 0) ? (
            <div className="space-y-3">
              {leaders.source.note && <p className="text-[11.5px] text-gold">{leaders.source.note}</p>}
              <LeadersGroup list={leaders.home ?? []} side={home} color={HOME} max={lmax} />
              <LeadersGroup list={leaders.away ?? []} side={away} color={AWAY} max={lmax} />
              <Checks list={d.leaderChecks} />
            </div>
          ) : ev.cat === "tennis" && d?.tennis ? (
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              {[
                { s: home, p: d.tennis.home },
                { s: away, p: d.tennis.away },
              ].map(({ s, p: tp }) => (
                <div key={s.name} className="rounded-xl bg-panel2 p-2.5">
                  <div className="flex items-center gap-1.5 font-bold">
                    <Logo src={s.logo} abbr={s.abbr} size={20} />
                    <span className="truncate">{s.name}</span>
                  </div>
                  <div className="tnum mt-1.5 text-[11.5px] text-mut">
                    Побед: <b className="text-fg">{tp.winPct}%</b> · {tp.seasonWL}
                  </div>
                  {tp.serveNote && <div className="tnum mt-0.5 text-[11px] text-mut2">{tp.serveNote}</div>}
                </div>
              ))}
            </div>
          ) : (
            m.ready ? (
              <NoDataBox
                title="Статистика игроков не опубликована"
                note={ev.kind === "esport" ? "По этим командам источники отдают только составы и счёт серий, без личной статистики." : "По этому турниру источники отдают только командный счёт, без фамилий."}
                checks={d?.leaderChecks}
              />
            ) : (
              Loading
            )
          )}
        </Block>

        {/* 9. ТАКТИЧЕСКАЯ ДОСКА */}
        {(ev.kind === "sport" || d?.lineups?.home || d?.lineups?.away) && (
          <Block
            sub={ev.kind === "sport" ? "Тактическая доска" : "Состав"}
            title={
              ev.cat === "hockey"
                ? "Расстановка на льду"
                : ev.cat === "basketball"
                  ? "Стартовые пятёрки на паркете"
                  : ev.cat === "volleyball"
                    ? "Расстановка на площадке (6 зон)"
                    : ev.cat === "tennis"
                      ? "Корт, покрытие и баланс игроков"
                      : ev.kind === "esport"
                        ? "Действующие составы"
                        : "Тактическая схема (11 игроков)"
            }
          >
            <TacticalBoard
              cat={ev.cat}
              home={homeMeta}
              away={awayMeta}
              lineups={d?.lineups ?? { home: null, away: null }}
              pre={ev.state === "pre"}
              ready={m.ready}
              ranks={ev.ranks}
              tennis={d?.tennis ?? null}
            />
          </Block>
        )}
      </div>

      {sportScoreUsed && (
        <div className="mt-3 flex justify-end">
          <SportScoreAttribution />
        </div>
      )}

      <p className="mt-1 text-[11.5px] text-mut2">
        Расчёт модели · {ev.source} · {p?.modelVer ?? snap.stats.config.modelVersion} · обновлено в {fmtTime(d?.at || snap.now)} МСК.
      </p>
    </article>
  );
}
