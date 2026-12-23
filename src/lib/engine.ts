import { readFileSync, writeFileSync } from "fs";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { adjustments, eventsCache, meta, predictions } from "@/db/schema";
import type {
  BankRow,
  Cat,
  Counts,
  Day,
  Detail,
  Enrich,
  Ev,
  EvFull,
  Game,
  Leader,
  Lineup,
  Market,
  ModelState,
  Odds,
  OddsBucketStat,
  Pick,
  PickStatus,
  PredView,
  QuotaReport,
  RecView,
  RestBucketStat,
  RestMatchSample,
  Snapshot,
  StatsView,
  TableRow,
  TennisProfile,
} from "./types";
import { FS_SPORTS, fetchDay, fetchH2H, fetchIncidents, fetchInjuries, fetchLineups, fetchOdds, fetchStats, fetchTable } from "./flashscore";
import {
  dailyFaceoffTeam,
  espnInjuries,
  espnOddsFallback,
  fetchTennisRanks,
  isKhl,
  isNhl,
  khlFallbackLineup,
  officialLeaders,
  resolveTeamColors,
  sourceChains,
  theOddsApiLookup,
} from "./leagues";
import { LP_WIKIS, dotaTeams, fetchDotaSeries, fetchLeaguepedia, fetchLiquipedia } from "./esports";
import {
  CONFIG,
  MARKET_NAME,
  classifyMiss,
  computeLiveProb,
  computeRest,
  fallbackInstantPick,
  fitPlatt,
  freshLearned,
  freshModel,
  learnFromOutcome,
  noVig,
  PLATT_MIN,
  predict,
  settle,
  statModel,
} from "./model";
import { countryFlagUrl, norm, sleep, teamPalette } from "./http";

type Row = Omit<typeof predictions.$inferSelect, "pick" | "id"> & { pick: Pick };

interface State {
  boot: Promise<void> | null;
  events: Map<string, EvFull>;
  enrich: Map<string, Enrich>;
  tried: Map<string, number>;
  detail: Map<string, Detail>;
  detailJobs: Map<string, Promise<Detail | null>>;
  preds: Map<string, Row>;
  adj: (typeof adjustments.$inferSelect)[];
  model: ModelState;
  dirty: Set<string>;
  tables: Map<string, { at: number; rows: TableRow[] }>;
  syncedAt: number;
  esportsAt: number;
  worldAt: number;
  /** Очередь дисциплин Liquipedia в бессерверном режиме: какая следующая и когда опрашивали последнюю. */
  wikiIdx: number;
  wikiAt: number;
  /** Последняя подгрузка изменений, сделанных другими экземплярами функции. */
  pulledAt: number;
  passAt: number;
  liveJob: Promise<void> | null;
  snap: { at: number; full: Snapshot } | null;
  settleLock: Promise<void>;
  failedFeeds: Set<string>;
}

const g = globalThis as typeof globalThis & { __prognoz5?: State };
const S: State = (g.__prognoz5 ??= {
  boot: null,
  events: new Map(),
  enrich: new Map(),
  tried: new Map(),
  detail: new Map(),
  detailJobs: new Map(),
  preds: new Map(),
  adj: [],
  model: freshModel(),
  dirty: new Set(),
  tables: new Map(),
  syncedAt: 0,
  esportsAt: 0,
  worldAt: 0,
  wikiIdx: 0,
  wikiAt: 0,
  pulledAt: 0,
  passAt: 0,
  liveJob: null,
  snap: null,
  settleLock: Promise.resolve(),
  failedFeeds: new Set(),
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START_BANK = 1_000_000;
const STAKE = 5_000;
const QUOTA_TARGET = 80;
/**
 * Vercel и Netlify замораживают функцию сразу после ответа, поэтому вечные фоновые циклы там не идут.
 * В этом режиме работу делает backgroundPass(), который запускается через after() и ограничен по времени.
 */
export const SERVERLESS = Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.SERVERLESS_MODE);
/** Не чаще одного прохода за это время на все экземпляры функции. Должно быть больше PASS_BUDGET. */
const PASS_EVERY = 75_000;
export const PASS_BUDGET = 45_000;
const LOCAL_DUMP = "/tmp/prognoz-v6-cache.json";

const mskDay = (t: number) => Math.floor((t + 3 * HOUR) / DAY);
const log = (...a: unknown[]) => console.log("[прогноз]", ...a);
const touch = () => {
  S.snap = null;
};

/** Средняя длительность матча по виду спорта для оценки момента окончания архивных игр. */
function sportDurationMs(cat: Cat): number {
  if (cat === "football") return 115 * 60_000;
  if (cat === "hockey") return 145 * 60_000;
  if (cat === "basketball") return 135 * 60_000;
  return 120 * 60_000;
}

const cleanLogoUrl = (u?: string | null) =>
  u && (/^data:image\//.test(u) || /^\/api\/img/.test(u) || /\.(png|jpe?g|svg|webp)(\?|$)/i.test(u)) ? u : null;

/** Санитизация события при загрузке из БД или сети: чинит битые иконки и заполняет флаги всех теннисистов. */
function sanitizeEv(raw: EvFull): EvFull {
  const e: EvFull = { ...raw };
  e.homeLogo = cleanLogoUrl(e.homeLogo);
  e.awayLogo = cleanLogoUrl(e.awayLogo);
  if (e.cat === "tennis") {
    const hc = e.homeCountry ?? e.ref?.hCountry ?? null;
    const ac = e.awayCountry ?? e.ref?.aCountry ?? null;
    e.homeCountry = hc;
    e.awayCountry = ac;
    e.homeFlag = e.homeFlag ?? countryFlagUrl(hc);
    e.awayFlag = e.awayFlag ?? countryFlagUrl(ac);
    e.homeLogo = e.homeLogo ?? e.homeFlag;
    e.awayLogo = e.awayLogo ?? e.awayFlag;
  }
  if (!e.calcSource) {
    const url = e.ref?.url ?? "";
    e.calcSource = /hockey\/russia\/khl\//.test(url)
      ? "KHL.ru (webcaster)"
      : /hockey\/usa\/nhl\//.test(url)
        ? "NHL.com · DailyFaceoff"
        : e.cat === "tennis"
          ? "ATP/WTA/ITF · Flashscore"
          : e.cat === "volleyball"
            ? "VolleyballWorld/CEV · Flashscore"
            : e.kind === "esport"
              ? e.source
              : "Flashscore";
  }
  if (e.cat === "tennis" && !e.homeFlag) e.homeFlag = countryFlagUrl("Мир");
  if (e.cat === "tennis" && !e.awayFlag) e.awayFlag = countryFlagUrl("Мир");
  if (e.cat === "tennis") {
    e.homeLogo = e.homeLogo ?? e.homeFlag ?? null;
    e.awayLogo = e.awayLogo ?? e.awayFlag ?? null;
  }
  if (e.state === "post" && !e.finishedAt) {
    e.finishedAt = e.ts + sportDurationMs(e.cat);
  }
  return e;
}

function sanitizeOdds(o?: Odds | null): Odds | null {
  if (!o) return null;
  const books = Array.isArray(o.books) ? o.books.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  const ot = Array.isArray(o.ot) ? o.ot.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  const dc = Array.isArray(o.dc) ? o.dc.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  const btts = Array.isArray(o.btts) ? o.btts.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  const totals = Array.isArray(o.totals) ? o.totals.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  const hcps = Array.isArray(o.hcps) ? o.hcps.map((b) => ({ ...b, prio: b.prio ?? 5 })) : [];
  if (!books.length && !ot.length && !totals.length && !btts.length && !hcps.length) return null;
  return { books, ot, dc, btts, totals, hcps, source: o.source };
}

function sanitizeEnrich(raw?: Enrich | null): Enrich | null {
  if (!raw) return null;
  return {
    at: raw.at ?? 0,
    home: Array.isArray(raw.home) ? raw.home : [],
    away: Array.isArray(raw.away) ? raw.away : [],
    h2h: Array.isArray(raw.h2h) ? raw.h2h : [],
    odds: sanitizeOdds(raw.odds),
    injuries: raw.injuries
      ? {
          home: Array.isArray(raw.injuries.home) ? raw.injuries.home : [],
          away: Array.isArray(raw.injuries.away) ? raw.injuries.away : [],
        }
      : null,
    injurySource: raw.injurySource ?? { name: "Flashscore", status: "no_data" },
    rating: raw.rating ?? null,
    tennisRanks: raw.tennisRanks ?? null,
  };
}

// ---------- Хранилище ----------

async function ensureSchema() {
  if (!hasDb) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS predictions (
      id serial PRIMARY KEY, event_key text NOT NULL CONSTRAINT predictions_event_key_unique UNIQUE, kind text NOT NULL, cat text NOT NULL, sport text NOT NULL,
      league text NOT NULL, home text NOT NULL, away text NOT NULL, home_logo text, away_logo text, commence timestamptz NOT NULL, pick jsonb NOT NULL,
      market text NOT NULL, probability real NOT NULL, odds real, close_odds real, published boolean NOT NULL, retro boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'pending', score_home integer, score_away integer, settled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE predictions ADD COLUMN IF NOT EXISTS close_odds real;
    CREATE TABLE IF NOT EXISTS adjustments (
      id serial PRIMARY KEY, event_key text NOT NULL, label text NOT NULL, score text NOT NULL, component text NOT NULL, old_value real NOT NULL,
      new_value real NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS events_cache (
      key text PRIMARY KEY, commence timestamptz NOT NULL, payload jsonb NOT NULL, enrich jsonb, detail jsonb, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS events_cache_commence_idx ON events_cache (commence);
  `);
}

type EventRow = typeof eventsCache.$inferSelect;
type PredRow = typeof predictions.$inferSelect;

function applyRows(evs: EventRow[], preds: PredRow[]) {
  for (const r of evs) {
    const cleanEv = sanitizeEv(r.payload as EvFull);
    S.events.set(r.key, cleanEv);
    const cleanEn = sanitizeEnrich(r.enrich as Enrich | null);
    if (cleanEn) S.enrich.set(r.key, cleanEn);
    if (r.detail) {
      const rawDet = r.detail as Partial<Detail>;
      // Пересобираем недостающие поля detail (rest, chains, sanitizeEnrich), чтобы старые записи никогда не вызывали ошибок
      if (rawDet.rest && Array.isArray(rawDet.recommendations) && rawDet.colors) {
        S.detail.set(r.key, {
          ...baseDetail(cleanEv, cleanEn),
          ...rawDet,
          enrich: cleanEn,
        });
      }
    }
  }
  for (const p of preds) S.preds.set(p.eventKey, { ...(p as Row), closeOdds: p.closeOdds ?? null });
}

type SyncMeta = { s: number; e: number; w?: number; i?: number; a?: number };

function applySync(v: SyncMeta) {
  S.syncedAt = Math.max(S.syncedAt, v.s);
  S.esportsAt = Math.max(S.esportsAt, v.e);
  S.worldAt = Math.max(S.worldAt, v.w ?? 0);
  if ((v.a ?? 0) > S.wikiAt) [S.wikiIdx, S.wikiAt] = [v.i ?? 0, v.a ?? 0];
}

const saveSync = () => setMeta("sync", { s: S.syncedAt, e: S.esportsAt, w: S.worldAt, i: S.wikiIdx, a: S.wikiAt } satisfies SyncMeta);

function applyModel(model?: ModelState) {
  if (model?.thr) S.model = { ...freshModel(), ...model, learned: { ...freshLearned(), ...(model.learned ?? {}) } };
}

/** Подтягивает из БД то, что посчитали другие экземпляры функции: только изменившиеся события и их прогнозы. */
async function pullChanges() {
  if (!SERVERLESS || !hasDb || Date.now() - S.pulledAt < 25_000) return;
  const since = new Date(S.pulledAt - 30_000);
  S.pulledAt = Date.now();
  const evs = await db.select().from(eventsCache).where(gt(eventsCache.updatedAt, since));
  const keys = evs.map((e) => e.key);
  const [preds, adj, m] = await Promise.all([
    keys.length ? db.select().from(predictions).where(inArray(predictions.eventKey, keys)) : Promise.resolve([] as PredRow[]),
    db.select().from(adjustments),
    db.select().from(meta).where(inArray(meta.key, ["model_v6", "sync"])),
  ]);
  // Ещё не сохранённые собственные изменения не затираем
  applyRows(evs.filter((e) => !S.dirty.has(e.key)), preds);
  S.adj = adj;
  applyModel(m.find((x) => x.key === "model_v6")?.value as ModelState | undefined);
  const sync = m.find((x) => x.key === "sync")?.value as SyncMeta | undefined;
  if (sync) applySync(sync);
  if (evs.length) touch();
}

async function restore() {
  if (!hasDb) {
    try {
      const raw = JSON.parse(readFileSync(LOCAL_DUMP, "utf8"));
      for (const [k, v] of raw.events ?? []) S.events.set(k, sanitizeEv(v));
      for (const [k, v] of raw.enrich ?? []) {
        const clean = sanitizeEnrich(v);
        if (clean) S.enrich.set(k, clean);
      }
      for (const [k, v] of raw.preds ?? [])
        S.preds.set(k, {
          ...v,
          commence: new Date(v.commence),
          createdAt: new Date(v.createdAt),
          settledAt: v.settledAt ? new Date(v.settledAt) : null,
        });
      if (raw.model?.thr) S.model = { ...freshModel(), ...raw.model, learned: { ...freshLearned(), ...(raw.model.learned ?? {}) } };
      S.syncedAt = raw.syncedAt ?? 0;
      S.esportsAt = raw.esportsAt ?? 0;
    } catch {
      // холодный старт
    }
    return;
  }
  const [evs, preds, adj, m] = await Promise.all([
    db.select().from(eventsCache).where(gt(eventsCache.commence, new Date(Date.now() - 8 * DAY))),
    db.select().from(predictions),
    db.select().from(adjustments),
    db.select().from(meta),
  ]);
  applyRows(evs, preds);
  S.adj = adj;
  applyModel(m.find((x) => x.key === "model_v6")?.value as ModelState | undefined);
  const sync = m.find((x) => x.key === "sync")?.value as SyncMeta | undefined;
  if (sync) applySync(sync);
  S.pulledAt = Date.now();
}

async function setMeta(key: string, value: unknown) {
  if (!hasDb) return;
  await db.insert(meta).values({ key, value }).onConflictDoUpdate({ target: meta.key, set: { value, updatedAt: new Date() } });
}

export function boot(): Promise<void> {
  return (S.boot ??= (async () => {
    await ensureSchema();
    await restore();
    log(`восстановлено событий: ${S.events.size}, прогнозов: ${S.preds.size}`);
    const today = mskDay(Date.now());
    const have = [...S.events.values()].filter((e) => mskDay(e.ts) === today).length;
    if (SERVERLESS && have >= 20) return;
    const first = refreshDays([0, 1, 2, -1]).catch((e) => log("первый сбор:", String(e)));
    if (have < 20) await Promise.race([first, sleep(22_000)]);
    if (!SERVERLESS) void loops(first);
  })().catch((e) => {
    S.boot = null;
    throw e;
  }));
}

async function forever(name: string, pause: number, fn: () => Promise<unknown>) {
  for (;;) {
    try {
      await fn();
    } catch (e) {
      log(name, String(e).slice(0, 200));
    }
    await sleep(pause);
  }
}

/** Начальное самообучение по уже завершённым событиям архива, если модель ещё не проходила цикл обучения. */
async function trainFromArchive() {
  recalibratePlatt();
  if ((S.model.learned?.trainedCount ?? 0) === 0) {
    const doneRows = [...S.preds.values()]
      .filter((r) => r.status === "won" || r.status === "lost")
      .sort((a, b) => +a.commence - +b.commence);
    for (const r of doneRows) {
      const en = S.enrich.get(r.eventKey);
      const rest = en ? computeRest(+r.commence, en.home, en.away, S.model.learned.restWeight) : null;
      learnFromOutcome(S.model, r.cat as Cat, r.pick, r.scoreHome ?? 0, r.scoreAway ?? 0, r.status === "won", rest);
    }
    if (doneRows.length > 0) await setMeta("model_v6", S.model);
  }
}

/** Право на проход: атомарная запись в БД, чтобы параллельные экземпляры функции не делали одну работу дважды. */
async function claimPass(every: number, hold = 0): Promise<boolean> {
  if (Date.now() - S.passAt < every) return false;
  S.passAt = Date.now();
  if (!hasDb) return true;
  // Длинный проход планировщика бронирует время вперёд, чтобы посетители не запускали параллельный
  const until = sql`now() + ${hold / 1000}::float8 * interval '1 second'`;
  const got = await db
    .insert(meta)
    .values({ key: "pass", value: {}, updatedAt: until })
    .onConflictDoUpdate({
      target: meta.key,
      set: { updatedAt: until },
      setWhere: sql`${meta.updatedAt} < now() - ${every / 1000}::float8 * interval '1 second'`,
    })
    .returning({ key: meta.key });
  return got.length > 0;
}

/** Один ограниченный по времени проход конвейера для Vercel/Netlify: счёт, расписание, киберспорт, анализ матчей. */
export async function backgroundPass(budget = PASS_BUDGET, force = false): Promise<void> {
  if (!SERVERLESS) return;
  const deadline = Date.now() + budget;
  try {
    await boot();
    if (await claimPass(force ? 0 : PASS_EVERY, Math.max(0, budget - PASS_BUDGET))) {
      await pullChanges();
      if (Date.now() - S.worldAt > 3 * HOUR) await refreshDays([0, 1, 2, -1]);
      else if (Date.now() - S.syncedAt > 60_000) await refreshLive();
      if ((S.model.learned?.trainedCount ?? 0) === 0) await trainFromArchive();

      // Liquipedia просит не больше одного запроса в 30 с, поэтому за проход берём одну дисциплину
      const wiki = async () => {
        if (Date.now() - S.wikiAt < 2 * 60_000) return;
        const w = LP_WIKIS[S.wikiIdx % LP_WIKIS.length];
        [S.wikiIdx, S.wikiAt] = [(S.wikiIdx + 1) % LP_WIKIS.length, Date.now()];
        await refreshEsports([w]).catch((e) => log("киберспорт", String(e).slice(0, 200)));
      };
      const worker = async (i: number) => {
        while (Date.now() < deadline && (await analyseNext(i, deadline)) > 0);
      };
      let working = true;
      // В длинном проходе планировщика счёт продолжает обновляться, а готовое сохраняется по ходу дела
      const live = async () => {
        while (working && Date.now() < deadline) {
          await sleep(1000);
          if (Date.now() - S.syncedAt < 80_000) continue;
          await refreshLive();
          await flush();
          await sleep(10_000);
        }
      };
      const work = Promise.all([wiki(), ...[0, 1, 2, 3, 4].map(worker)]).finally(() => {
        working = false;
      });
      await Promise.all([work, live()]);
      await prune();
    }
  } catch (e) {
    log("проход:", String(e).slice(0, 200));
  } finally {
    // Сохраняем всё накопленное, даже если проход прервался
    let before = Infinity;
    while (hasDb && S.dirty.size && S.dirty.size < before) {
      before = S.dirty.size;
      await flush().catch((e) => log("сохранение:", String(e).slice(0, 200)));
    }
    if (!hasDb) await flush();
  }
}

async function loops(first: Promise<unknown>) {
  await first;
  await trainFromArchive();
  for (const [k, en] of S.enrich) {
    const e = S.events.get(k);
    if (e?.kind === "sport") await applyPick(e, en);
  }
  await trainFromArchive();
  touch();

  void forever("лайв", 90_000, () => refreshLive());
  void forever("мир", 60_000, async () => {
    if (Date.now() - S.worldAt < 3 * HOUR) return;
    await refreshDays([-1, 0, 1, 2]);
  });
  void forever("киберспорт", 60_000, async () => {
    if (Date.now() - S.esportsAt < 15 * 60_000) return;
    await refreshEsports();
  });
  for (let i = 0; i < 5; i++) void forever(`конвейер-${i}`, 900, () => analyseNext(i));
  void forever("сохранение", 15_000, flush);
  void forever("уборка", HOUR, prune);
}

// ---------- Дедупликация и сбор расписания ----------

function dedupSig(e: EvFull): string {
  const pair = [norm(e.home).slice(0, 14), norm(e.away).slice(0, 14)].join("|");
  return `${e.cat}:${mskDay(e.ts)}:${pair}`;
}

function merge(list: EvFull[]) {
  const bySig = new Map<string, string>();
  for (const [k, existing] of S.events) {
    if (existing.kind === "sport") bySig.set(dedupSig(existing), k);
  }
  for (const raw of list) {
    const e = sanitizeEv(raw);
    const dupKey = e.kind === "sport" ? bySig.get(dedupSig(e)) : undefined;
    const key = dupKey ?? e.key;
    const old = S.events.get(key);
    if (old) {
      e.key = key;
      e.homeLogo ??= old.homeLogo;
      e.awayLogo ??= old.awayLogo;
      e.homeFlag ??= old.homeFlag;
      e.awayFlag ??= old.awayFlag;
      e.colors ??= old.colors;
      e.line ??= old.line;
      // Фиксируем точный момент завершения матча в онлайне для вывода сверху вниз в «Прошедших»
      if (e.state === "post") {
        const recentLiveFinish = old.state !== "post" && Date.now() - e.ts < 5 * HOUR;
        e.finishedAt = recentLiveFinish ? Date.now() : (old.finishedAt ?? e.ts + sportDurationMs(e.cat));
      }
      if (old.state === "post" && e.state !== "post" && e.state !== "off") continue;
      if (
        e.state === old.state &&
        e.hs === old.hs &&
        e.as === old.as &&
        e.ts === old.ts &&
        e.status === old.status &&
        e.homeLogo === old.homeLogo &&
        e.homeFlag === old.homeFlag &&
        e.awayFlag === old.awayFlag
      )
        continue;
    } else {
      if (e.kind === "sport") bySig.set(dedupSig(e), e.key);
      if (e.state === "post" && !e.finishedAt) e.finishedAt = e.ts + sportDurationMs(e.cat);
    }
    S.events.set(e.key, e);
    S.dirty.add(e.key);
  }
  touch();
}

async function refreshDays(days: number[]) {
  let ok = 0;
  for (const d of days)
    for (const s of FS_SPORTS) {
      try {
        merge(await fetchDay(s, d));
        S.failedFeeds.delete(`${s.name} (день +${d})`);
        ok++;
      } catch (e) {
        S.failedFeeds.add(`${s.name} (день +${d})`);
        log(`${s.name}, день ${d}: ${String(e).slice(0, 120)}`);
      }
    }
  if (ok) {
    S.syncedAt = Date.now();
    if (days.includes(1)) S.worldAt = Date.now();
    await saveSync();
  }
  await settleAll();
}

export function refreshLive(): Promise<void> {
  return (S.liveJob ??= (async () => {
    const today = mskDay(Date.now());
    const tail = [...S.events.values()].some(
      (e) => e.kind === "sport" && mskDay(e.ts) === today - 1 && (e.state === "in" || (e.state === "pre" && e.ts > Date.now() - 6 * HOUR)),
    );
    await refreshDays(tail ? [0, -1] : [0]);
  })().finally(() => {
    S.liveJob = null;
  }));
}

async function refreshEsports(wikis = LP_WIKIS) {
  const teams = await dotaTeams().catch(() => new Map<string, { rating: number; logo: string | null }>());
  const put = async (list: EvFull[]) => {
    for (const e of list) {
      if (e.game === "dota2") {
        e.homeLogo ??= teams.get(norm(e.home))?.logo ?? null;
        e.awayLogo ??= teams.get(norm(e.away))?.logo ?? null;
      }
    }
    merge(list);
    S.esportsAt = Date.now();
    await analyseEsports(teams);
    await settleAll();
  };
  const od = wikis.some((w) => w.game === "dota2") ? await fetchDotaSeries().catch(() => [] as EvFull[]) : [];
  for (const w of wikis) {
    try {
      const list = await fetchLiquipedia(w);
      if (w.game === "dota2") {
        const seen = new Set(list.map((e) => [norm(e.home), norm(e.away)].sort().join("|") + mskDay(e.ts)));
        list.push(...od.filter((e) => !seen.has([norm(e.home), norm(e.away)].sort().join("|") + mskDay(e.ts))));
      }
      await put(list);
    } catch (e) {
      log(`Liquipedia ${w.label} недоступна (${String(e).slice(0, 60)}), использую резерв`);
      if (w.game === "dota2") await put(od);
      if (w.game === "lol") await put(await fetchLeaguepedia().catch(() => []));
    }
  }
  S.esportsAt = Date.now();
  await saveSync();
}

async function analyseEsports(teams: Map<string, { rating: number }>) {
  const all = [...S.events.values()].filter((e) => e.kind === "esport");
  const index = new Map<string, EvFull[]>();
  const id = (e: EvFull, n: string) => `${e.game}|${norm(n)}`;
  for (const e of all)
    if (e.state === "post" && e.hs != null && e.as != null)
      for (const n of [e.home, e.away]) index.set(id(e, n), [...(index.get(id(e, n)) ?? []), e]);
  const games = (e: EvFull, n: string, vs?: string): Game[] => {
    const seen = new Set<string>();
    return (index.get(id(e, n)) ?? [])
      .filter((x) => x.ts < e.ts - 1000 && (!vs || norm(x.home) === norm(vs) || norm(x.away) === norm(vs)))
      .sort((a, b) => b.ts - a.ts)
      .map((x) => {
        const home = norm(x.home) === norm(n);
        const [gf, ga] = home ? [x.hs!, x.as!] : [x.as!, x.hs!];
        return {
          id: x.key,
          ts: x.ts,
          opp: home ? x.away : x.home,
          oppLogo: home ? x.awayLogo : x.homeLogo,
          home,
          gf,
          ga,
          r: gf > ga ? "W" : gf < ga ? "L" : "D",
          league: x.league,
        } as Game;
      })
      .filter((x) => !seen.has(`${norm(x.opp)}${mskDay(x.ts)}`) && !!seen.add(`${norm(x.opp)}${mskDay(x.ts)}`))
      .slice(0, 12);
  };
  for (const e of all) {
    if (e.state === "in" || e.state === "off" || e.ts > Date.now() + 3 * DAY || (e.state === "post" && S.preds.has(e.key))) continue;
    const [a, b] = [teams.get(norm(e.home)), teams.get(norm(e.away))];
    const rating = e.game === "dota2" && a && b && e.state === "pre" ? { h: a.rating, a: b.rating } : null;
    const en: Enrich = {
      at: Date.now(),
      home: games(e, e.home),
      away: games(e, e.away),
      h2h: games(e, e.home, e.away),
      odds: null,
      injuries: null,
      injurySource: { name: e.source, status: "no_data", chain: ["Liquipedia", "OpenDota"] },
      rating,
    };
    S.enrich.set(e.key, en);
    S.dirty.add(e.key);
    await applyPick(e, en);
  }
}

// ---------- Аналитика события ----------

async function buildEnrich(ev: EvFull): Promise<Enrich> {
  const post = ev.state === "post";
  const team = ev.cat === "football" || ev.cat === "hockey" || ev.cat === "basketball";
  const chains = sourceChains(ev);

  const [games, primaryOdds, fsOdds, inj, tennisRanks] = await Promise.all([
    fetchH2H(ev),
    !post ? theOddsApiLookup(ev).catch(() => null) : Promise.resolve(null),
    fetchOdds(ev, post).catch(() => null),
    team && ev.prio >= 55 ? fetchInjuries(ev).catch(() => null) : Promise.resolve(null),
    ev.cat === "tennis" ? fetchTennisRanks(ev).catch(() => null) : Promise.resolve(null),
  ]);

  let odds = sanitizeOdds(primaryOdds ?? fsOdds);
  if (!odds && !post) {
    odds = sanitizeOdds(await espnOddsFallback(ev).catch(() => null));
  }
  if (odds && !odds.source) {
    odds.source = { name: "Flashscore Odds", status: "ok", chain: chains.odds };
  }

  let injuries = inj;
  let injurySource: Enrich["injurySource"] = {
    name: isKhl(ev) ? "KHL.ru (webcaster) · Flashscore" : "Flashscore",
    status: injuries && injuries.home.length + injuries.away.length > 0 ? "ok" : "no_data",
    chain: chains.injuries,
    note:
      injuries && injuries.home.length + injuries.away.length > 0
        ? "Кадровая сводка получена"
        : `Проверено: ${chains.injuries.join(" → ")} · список травмированных не опубликован`,
  };

  if (injurySource.status === "no_data" && team) {
    const fb = await espnInjuries(ev).catch(() => null);
    if (fb) {
      injuries = fb.data;
      injurySource = { ...fb.source, chain: chains.injuries };
    }
  }

  return {
    at: Date.now(),
    ...games,
    odds,
    injuries,
    injurySource,
    tennisRanks: tennisRanks
      ? {
          hRank: tennisRanks.hRank,
          hPts: tennisRanks.hPts,
          aRank: tennisRanks.aRank,
          aPts: tennisRanks.aPts,
          source: tennisRanks.source,
        }
      : null,
  };
}

function nextTarget(workerIdx: number): EvFull | null {
  const now = Date.now();
  const today = mskDay(now);
  const sportPredCount: Record<string, number> = {};
  for (const p of S.preds.values()) {
    if (p.kind === "sport" && !p.retro) {
      const d = mskDay(+p.commence) - today;
      if (d === 0 || d === 1) {
        const k = `${d}:${p.cat}`;
        sportPredCount[k] = (sportPredCount[k] ?? 0) + 1;
      }
    }
  }

  let best: EvFull | null = null;
  let top = -1;
  let idx = 0;
  for (const e of S.events.values()) {
    idx++;
    if (e.kind !== "sport" || !e.ref) continue;
    if (S.tried.has(`lock:${e.key}`)) continue;
    const en = S.enrich.get(e.key);
    const tried = S.tried.get(e.key) ?? 0;
    if (now - tried < 20 * 60_000) continue;

    const d = mskDay(e.ts) - today;
    let score = -1;
    if (e.state === "pre" && e.ts > now && e.ts < now + 2 * DAY + 12 * HOUR) {
      const soon = e.ts - now < 90 * 60_000;
      const stale = !en || now - en.at > (soon ? 35 * 60_000 : 3 * HOUR);
      if (stale) {
        const catHave = sportPredCount[`${d === 0 ? 0 : 1}:${e.cat}`] ?? 0;
        const quotaBoost = catHave < 18 ? 280 - catHave * 12 : 0;
        const dayBoost = d === 0 ? 180 : d === 1 ? 160 : 60;
        score = 1000 + e.prio + quotaBoost + dayBoost + (soon ? 260 : 0) + (en ? 0 : 220) + ((idx + workerIdx) % 7);
      }
    } else if (e.state === "post" && !S.preds.has(e.key) && !en && e.ts > now - 40 * HOUR && e.prio >= 45) {
      score = 400 + e.prio;
    }
    if (score > top) [best, top] = [e, score];
  }
  if (best) S.tried.set(`lock:${best.key}`, now);
  return top >= 0 ? best : null;
}

/** Возвращает число обработанных матчей: 0 означает, что очередь пуста. */
async function analyseNext(workerIdx = 0, deadline = Infinity): Promise<number> {
  let done = 0;
  for (let batch = 0; batch < 12; batch++) {
    if (Date.now() > deadline) break;
    const ev = nextTarget(workerIdx);
    if (!ev) break;
    done++;
    S.tried.set(ev.key, Date.now());
    try {
      const en = await buildEnrich(ev);
      S.enrich.set(ev.key, en);
      const cur = S.events.get(ev.key) ?? ev;
      const b = en.odds?.books[0] ?? (en.odds?.ot[0] ? { ...en.odds.ot[0], d: null } : null);
      if (b) cur.line = { h: b.h, d: b.d, a: b.a, book: b.book };
      S.dirty.add(ev.key);
      await applyPick(cur, en);
      touch();
    } catch (e) {
      log(`анализ ${ev.home} — ${ev.away}: ${String(e).slice(0, 100)}`);
      await sleep(1800);
    } finally {
      S.tried.delete(`lock:${ev.key}`);
    }
  }

  if (workerIdx === 0 && Date.now() < deadline) {
    const now = Date.now();
    const t = [...S.events.values()]
      .filter(
        (e) =>
          e.kind === "sport" &&
          e.prio >= 66 &&
          e.state !== "off" &&
          e.ts > now - 24 * HOUR &&
          e.ts < now + 30 * HOUR &&
          !S.detailJobs.has(e.key) &&
          !fresh(e, S.detail.get(e.key)) &&
          e.state !== "in" &&
          now - (S.tried.get(`d${e.key}`) ?? 0) > 30 * 60_000,
      )
      .sort((a, b) => b.prio - a.prio || Math.abs(a.ts - now) - Math.abs(b.ts - now))[0];
    if (t) {
      S.tried.set(`d${t.key}`, now);
      await loadDetail(t);
      done++;
    }
  }
  return done;
}

async function applyPick(ev: EvFull, en: Enrich) {
  const now = Date.now();
  const old = S.preds.get(ev.key);
  const pre = ev.state === "pre" && ev.ts > now;
  if (!pre && (ev.state !== "post" || old)) return;
  if (old && old.status !== "pending") return;

  const pick = predict(ev, en, S.model);
  if (!pick) return;
  if (old?.pick?.openOdds && !pick.openOdds) pick.openOdds = old.pick.openOdds;
  if (!pick.openOdds && pick.odds) pick.openOdds = pick.odds;
  const same = old && old.pick.market === pick.market && old.pick.sel === pick.sel && old.pick.line === pick.line && (old.pick.unit ?? null) === (pick.unit ?? null);
  pick.firstOdds = (same ? (old.pick.firstOdds ?? old.odds) : null) ?? pick.odds;

  const status: PickStatus = pre ? "pending" : settle(ev, pick);
  const row: Row = {
    eventKey: ev.key,
    kind: ev.kind,
    cat: ev.cat,
    sport: ev.sport,
    league: ev.league,
    home: ev.home,
    away: ev.away,
    homeLogo: ev.homeLogo,
    awayLogo: ev.awayLogo,
    commence: new Date(ev.ts),
    pick,
    market: pick.market,
    probability: pick.p,
    odds: pick.odds,
    closeOdds: pick.odds,
    published: pick.published,
    retro: !pre,
    status,
    scoreHome: pre ? null : ev.hs,
    scoreAway: pre ? null : ev.as,
    settledAt: pre ? null : new Date(ev.finishedAt ?? ev.ts + sportDurationMs(ev.cat)),
    createdAt: old?.createdAt ?? new Date(),
  };

  if (hasDb) {
    await db
      .insert(predictions)
      .values(row)
      .onConflictDoUpdate({
        target: predictions.eventKey,
        set: {
          pick,
          market: row.market,
          probability: row.probability,
          odds: row.odds,
          closeOdds: row.closeOdds,
          published: row.published,
          commence: row.commence,
          homeLogo: row.homeLogo,
          awayLogo: row.awayLogo,
        },
        setWhere: sql`${predictions.status} = 'pending' and ${predictions.commence} > now()`,
      });
  }
  S.preds.set(ev.key, row);
}

function recalibratePlatt() {
  const byCat = new Map<string, { pRaw: number; y: 0 | 1 }[]>();
  for (const r of S.preds.values()) {
    if (r.status !== "won" && r.status !== "lost") continue;
    // Прогнозы старых версий без pRaw для калибровки не годятся: там записана уже откалиброванная вероятность
    const pRaw = r.pick.pRaw;
    if (pRaw == null || r.pick.modelVer !== CONFIG.modelVersion) continue;
    const arr = byCat.get(r.cat) ?? [];
    arr.push({ pRaw, y: r.status === "won" ? 1 : 0 });
    byCat.set(r.cat, arr);
  }
  for (const [cat, samples] of byCat) {
    if (samples.length >= PLATT_MIN) S.model.platt[cat] = fitPlatt(samples.slice(-600));
  }
}

/** Расчёт завершённых матчей: +5 000 ₽ / −5 000 ₽ в банк, аналитический разбор и самообучение весов модели. */
function settleAll(): Promise<void> {
  return (S.settleLock = S.settleLock
    .then(async () => {
      const now = Date.now();
      const list = [...S.preds.values()]
        .filter((p) => p.status === "pending" && p.commence.getTime() < now)
        .sort((a, b) => +a.commence - +b.commence);
      let changed = false;
      let changedElsewhere = false;

      for (const row of list) {
        const ev = S.events.get(row.eventKey);
        const old = now - +row.commence > 2 * DAY;
        let status: PickStatus;
        if (ev?.state === "post") status = settle(ev, row.pick);
        else if (old || (ev?.state === "off" && now - +row.commence > 3 * HOUR)) status = "void";
        else continue;

        const next: Row = {
          ...row,
          status,
          scoreHome: ev?.hs ?? null,
          scoreAway: ev?.as ?? null,
          settledAt: new Date(),
        };
        if (hasDb) {
          const claimed = await db
            .update(predictions)
            .set({
              status,
              scoreHome: next.scoreHome,
              scoreAway: next.scoreAway,
              settledAt: next.settledAt,
              closeOdds: next.closeOdds,
            })
            .where(and(eq(predictions.eventKey, row.eventKey), eq(predictions.status, "pending")))
            .returning({ key: predictions.eventKey });
          S.dirty.add(row.eventKey);
          // Матч уже рассчитал другой экземпляр функции: повторно на нём не обучаемся
          if (!claimed.length) {
            S.preds.set(row.eventKey, next);
            changedElsewhere = true;
            continue;
          }
        }
        S.preds.set(row.eventKey, next);
        changed = true;

        if (status === "void") continue;
        const en = S.enrich.get(row.eventKey);
        const rest = en ? computeRest(+row.commence, en.home, en.away, S.model.learned.restWeight) : null;
        const changes = learnFromOutcome(
          S.model,
          row.cat as Cat,
          row.pick,
          ev?.hs ?? 0,
          ev?.as ?? 0,
          status === "won",
          rest,
        );

        if (!row.published || row.retro || row.odds == null) continue;
        for (const c of changes) {
          const item = {
            id: S.adj.length + 1,
            eventKey: row.eventKey,
            label: `${row.home} — ${row.away}`,
            score: `${ev?.hs}:${ev?.as}`,
            component: c.component,
            oldValue: c.from,
            newValue: c.to,
            reason: c.reason,
            createdAt: new Date(),
          };
          if (hasDb) {
            const [a] = await db
              .insert(adjustments)
              .values({
                eventKey: item.eventKey,
                label: item.label,
                score: item.score,
                component: item.component,
                oldValue: item.oldValue,
                newValue: item.newValue,
                reason: item.reason,
              })
              .returning();
            if (a) S.adj.push(a);
          } else {
            S.adj.push(item);
          }
        }
      }
      if (changed) {
        recalibratePlatt();
        await setMeta("model_v6", S.model);
        touch();
      } else if (changedElsewhere) touch();
    })
    .catch((e) => log("расчёт:", String(e).slice(0, 200))));
}

async function flush() {
  if (!hasDb) {
    try {
      const payload = {
        syncedAt: S.syncedAt,
        esportsAt: S.esportsAt,
        model: S.model,
        events: [...S.events.entries()].slice(-1400),
        enrich: [...S.enrich.entries()].slice(-800),
        preds: [...S.preds.entries()].slice(-1000),
      };
      writeFileSync(LOCAL_DUMP, JSON.stringify(payload));
    } catch {
      // ignore read-only fs
    }
    return;
  }
  const keys = [...S.dirty].slice(0, 400);
  if (!keys.length) return;
  const rows = keys.flatMap((k) => {
    const e = S.events.get(k);
    return e ? [{ key: k, commence: new Date(e.ts), payload: e, enrich: S.enrich.get(k) ?? null, detail: S.detail.get(k) ?? null }] : [];
  });
  for (let i = 0; i < rows.length; i += 80)
    await db
      .insert(eventsCache)
      .values(rows.slice(i, i + 80))
      .onConflictDoUpdate({
        target: eventsCache.key,
        set: {
          commence: sql`excluded.commence`,
          payload: sql`excluded.payload`,
          // Экземпляр, который не анализировал матч, не должен стирать готовую аналитику
          enrich: sql`coalesce(excluded.enrich, ${eventsCache.enrich})`,
          detail: sql`coalesce(excluded.detail, ${eventsCache.detail})`,
          updatedAt: new Date(),
        },
      });
  for (const k of keys) S.dirty.delete(k);
}

async function prune() {
  const limit = Date.now() - 8 * DAY;
  if (hasDb) await db.delete(eventsCache).where(lt(eventsCache.commence, new Date(limit)));
  for (const [k, e] of S.events) if (e.ts < limit) for (const m of [S.events, S.enrich, S.detail, S.tried]) m.delete(k);
}

// ---------- Сборка аналитики страницы события (EventAnalytics) ----------

function fresh(ev: EvFull, d?: Detail): boolean {
  if (!d) return false;
  if (ev.kind === "esport") return d.enrich?.at === S.enrich.get(ev.key)?.at;
  const age = Date.now() - d.at;
  if (ev.state === "in") return age < 60_000;
  if (ev.state === "post") return d.at > ev.ts + 90 * 60_000 && age < DAY;
  return age < (ev.ts - Date.now() < 90 * 60_000 ? 10 * 60_000 : 3 * HOUR);
}

function buildRecommendations(ev: EvFull, p: Pick | null): RecView[] {
  const raw =
    p?.recs ??
    (p
      ? [
          {
            market: p.market,
            sel: p.sel,
            label: p.label,
            line: p.line,
            p: p.p,
            noVigP: p.noVigP,
            odds: p.odds,
            fair: p.fair,
            book: p.book,
            edge: p.edge,
            ev: p.ev,
            safe: p.published,
          },
        ]
      : []);
  return raw.map((r) => ({
    ...r,
    status: ev.state === "post" ? settle(ev, r) : "pending",
  }));
}

function buildTennisBlock(ev: EvFull, en: Enrich | null): Detail["tennis"] {
  if (ev.cat !== "tennis") return null;
  const surf = ev.surface ?? "Хард";
  const rk = en?.tennisRanks;
  const isWomen = /wta|women|женщин/i.test(`${ev.league} ${ev.ref?.url ?? ""}`);
  const tour = isWomen ? "WTA" : /atp/i.test(`${ev.league} ${ev.ref?.url ?? ""}`) ? "ATP" : "ITF / Challenger";

  const makeProf = (games: Game[], rank: number | null, points: number | null, country?: string | null, flag?: string | null): TennisProfile => {
    const w = games.filter((g) => g.r === "W").length;
    const l = games.filter((g) => g.r === "L").length;
    const sg = games.filter((g) => !g.surface || g.surface === surf);
    const sw = sg.filter((g) => g.r === "W").length;
    const sl = sg.filter((g) => g.r === "L").length;
    const setsWon = games.reduce((s, g) => s + g.gf, 0);
    const setsLost = games.reduce((s, g) => s + g.ga, 0);
    return {
      rank,
      points,
      country: country ?? null,
      flag: flag ?? countryFlagUrl(country),
      seasonWL: games.length ? `${w}В – ${l}П` : "нет матчей",
      surface: surf,
      surfaceWL: sg.length ? `${sw}В – ${sl}П (${surf.toLowerCase()})` : "0В – 0П",
      winPct: games.length ? Math.round((w / games.length) * 100) : 50,
      serveNote: games.length ? `Баланс сетов: ${setsWon}:${setsLost}` : undefined,
    };
  };

  return {
    surface: surf,
    tour,
    home: makeProf(en?.home ?? [], rk?.hRank ?? null, rk?.hPts ?? null, ev.homeCountry ?? ev.ref?.hCountry, ev.homeFlag),
    away: makeProf(en?.away ?? [], rk?.aRank ?? null, rk?.aPts ?? null, ev.awayCountry ?? ev.ref?.aCountry, ev.awayFlag),
    source: {
      name: rk?.source ?? `${tour} Rankings · Flashscore`,
      status: rk?.hRank || rk?.aRank || (en?.home.length ?? 0) > 0 ? "ok" : "fallback",
    },
  };
}

function baseDetail(ev: EvFull, rawEn: Enrich | null): Detail {
  const en = sanitizeEnrich(rawEn);
  const chains = sourceChains(ev);
  const row = S.preds.get(ev.key);
  const pick = row?.pick ?? (en ? predict(ev, en, S.model) : null);
  const m = en ? statModel(ev.cat, en, ev.bo, ev.surface, S.model.learned, ev.ts) : null;
  let probs: Detail["probs"] = m ? { h: m.h, d: ev.cat === "football" || ev.cat === "hockey" ? m.d : null, a: m.a } : null;
  let noVigProbs: Detail["noVigProbs"] = null;

  const b = en?.odds?.books?.[0];
  const ot = en?.odds?.ot?.[0];
  if (b) {
    const nv = b.d ? noVig(b.h, b.d, b.a) : noVig(b.h, b.a);
    noVigProbs = { h: nv[0], d: b.d ? nv[1] : null, a: b.d ? nv[2] : nv[1], book: b.book };
    const w = m ? (S.model.learned?.statWeightByCat?.[ev.cat] ?? S.model.statWeight) : 0;
    probs = {
      h: (1 - w) * noVigProbs.h + w * (m?.h ?? noVigProbs.h),
      d: noVigProbs.d != null ? (1 - w) * noVigProbs.d + w * (m?.d ?? noVigProbs.d) : null,
      a: (1 - w) * noVigProbs.a + w * (m?.a ?? noVigProbs.a),
    };
  } else if (ot) {
    const nv = noVig(ot.h, ot.a);
    noVigProbs = { h: nv[0], d: null, a: nv[1], book: ot.book };
    if (!probs) probs = { h: nv[0], d: null, a: nv[1] };
  }

  const rest = computeRest(ev.ts, en?.home ?? [], en?.away ?? [], S.model.learned?.restWeight ?? CONFIG.restBaseWeight, ev.home, ev.away);

  return {
    at: 0,
    enrich: en,
    rest,
    recommendations: buildRecommendations(ev, pick),
    liveProb: computeLiveProb(ev, en),
    stats: [],
    incidents: [],
    table: null,
    tennis: buildTennisBlock(ev, en),
    lineups: { home: null, away: null, chain: chains.lineups },
    leaders: null,
    leaderChain: chains.leaders,
    tableChain: chains.table,
    h2hChain: chains.h2h,
    oddsChain: chains.odds,
    matrix: m?.matrix ? m.matrix.slice(0, 6).map((r) => r.slice(0, 6)) : null,
    probs,
    noVigProbs,
    colors: ev.colors ?? { home: teamPalette(ev.home, false), away: teamPalette(ev.away, true) },
  };
}

function ratingLeaders(l: Lineup | null): Leader[] {
  if (!l) return [];
  return [...l.units.flatMap((u) => u.rows.flat()), ...l.bench]
    .filter((p) => p.rating)
    .sort((a, b) => b.rating! - a.rating!)
    .slice(0, 3)
    .map((p) => ({
      name: p.name,
      photo: p.photo,
      flag: p.flag,
      sub: [p.role, p.number && `№${p.number}`, p.nat].filter(Boolean).join(" · "),
      value: p.rating!,
      text: p.rating!.toFixed(1).replace(".", ","),
    }));
}

function loadDetail(ev: EvFull): Promise<Detail | null> {
  const run = S.detailJobs.get(ev.key);
  if (run) return run;
  const job = (async () => {
    let en = S.enrich.get(ev.key) ?? null;
    if (!en && ev.ref) {
      en = await buildEnrich(ev).catch(() => null);
      if (en) {
        S.enrich.set(ev.key, en);
        await applyPick(ev, en);
      }
    }
    const d = baseDetail(ev, en);
    if (ev.ref) {
      const played = ev.state === "in" || ev.state === "post";
      const hasBoard = ev.cat === "football" || ev.cat === "hockey" || ev.cat === "basketball" || ev.cat === "volleyball";
      const tk = `${ev.ref.tour}_${ev.ref.stage}`;
      const table = async () => {
        if (ev.cat === "tennis") return [];
        const c = S.tables.get(tk);
        const has = (r: TableRow[]) => r.some((x) => x.id === ev.ref!.h);
        if (c && Date.now() - c.at < HOUR && has(c.rows)) return c.rows;
        const rows = await fetchTable(ev);
        S.tables.set(tk, { at: Date.now(), rows });
        return rows;
      };
      const [rows, lineups, stats, inc, off, colors] = await Promise.all([
        table().catch(() => []),
        hasBoard ? fetchLineups(ev, en?.home ?? [], en?.away ?? []).catch(() => null) : Promise.resolve(null),
        played ? fetchStats(ev).catch(() => []) : Promise.resolve([]),
        played && (ev.cat === "football" || ev.cat === "hockey") ? fetchIncidents(ev).catch(() => []) : Promise.resolve([]),
        officialLeaders(ev).catch(() => null),
        resolveTeamColors(ev).catch(() => d.colors),
      ]);
      d.colors = colors;
      ev.colors = colors;
      if (rows.length > 1) {
        d.table = {
          rows,
          homeId: ev.ref.h,
          awayId: ev.ref.a,
          source: { name: isKhl(ev) ? "KHL.ru · Flashscore" : "Flashscore Standings", status: "ok" },
        };
      }
      if (lineups) {
        d.lineups = { ...lineups, chain: d.lineups.chain };
      }
      if (!d.lineups.home && isKhl(ev)) d.lineups.home = await khlFallbackLineup(ev.home, ev.ref.hs).catch(() => null);
      if (!d.lineups.away && isKhl(ev)) d.lineups.away = await khlFallbackLineup(ev.away, ev.ref.as).catch(() => null);
      if (!d.lineups.home && isNhl(ev)) d.lineups.home = (await dailyFaceoffTeam(ev.ref.hs).catch(() => null))?.lineup ?? null;
      if (!d.lineups.away && isNhl(ev)) d.lineups.away = (await dailyFaceoffTeam(ev.ref.as).catch(() => null))?.lineup ?? null;

      d.stats = stats;
      d.incidents = inc;
      const [h, a] = [ratingLeaders(d.lineups.home), ratingLeaders(d.lineups.away)];
      d.leaders =
        off ??
        (h.length && a.length
          ? { home: h, away: a, label: "Лучшие по рейтингу за матч", source: { name: "Flashscore", status: "ok" } }
          : null);
    }
    d.at = Date.now();
    S.detail.set(ev.key, d);
    S.dirty.add(ev.key);
    return d;
  })().finally(() => S.detailJobs.delete(ev.key));
  S.detailJobs.set(ev.key, job);
  return job;
}

export async function getMatch(key: string, wait: number): Promise<{ ev: Ev; detail: Detail; ready: boolean } | null> {
  await boot();
  let ev = S.events.get(key);
  if (!ev && hasDb) {
    const dbRow = (await db.select().from(eventsCache).where(eq(eventsCache.key, key)).limit(1).catch(() => []))[0];
    if (dbRow) {
      ev = sanitizeEv(dbRow.payload as EvFull);
      S.events.set(key, ev);
      const en = sanitizeEnrich(dbRow.enrich as Enrich | null);
      if (en) S.enrich.set(key, en);
    }
  }
  if (!ev) return null;

  let d = S.detail.get(key) ?? null;
  let ready = fresh(ev, d ?? undefined);
  if (!ready) {
    const job = loadDetail(ev).catch(() => null);
    const got = await Promise.race([job, sleep(d ? Math.min(wait, 350) : wait).then(() => null)]);
    if (got) [d, ready] = [got, true];
  }
  const cur = S.events.get(key) ?? ev;
  const en = sanitizeEnrich(d?.enrich ?? S.enrich.get(key) ?? null);
  const safeBase = baseDetail(cur, en);
  const outDetail: Detail = d
    ? {
        ...safeBase,
        ...d,
        enrich: en,
        rest: d.rest ?? safeBase.rest,
        recommendations: Array.isArray(d.recommendations) && d.recommendations.length ? d.recommendations : safeBase.recommendations,
        stats: Array.isArray(d.stats) ? d.stats : [],
        incidents: Array.isArray(d.incidents) ? d.incidents : [],
        lineups: {
          home: d.lineups?.home ?? null,
          away: d.lineups?.away ?? null,
          chain: d.lineups?.chain ?? safeBase.lineups.chain,
        },
        colors: d.colors ?? safeBase.colors,
        liveProb: computeLiveProb(cur, en),
      }
    : safeBase;

  return { ev: view(cur), detail: outDetail, ready };
}

// ---------- Выдача снапшота ----------

function calcClv(row?: Row): number | null {
  // odds обновляется до старта матча, то есть к началу это и есть линия закрытия; firstOdds — кф первой публикации
  const first = row?.pick.firstOdds;
  if (!row?.odds || row.odds <= 1 || !first || row.retro) return null;
  return Math.round((first / row.odds - 1) * 10000) / 10000;
}

function view(e: EvFull): Ev {
  const { ref: _r, reg: _g, ...rest } = e as EvFull & { ja?: string; jb?: string };
  delete rest.ja;
  delete rest.jb;
  const p = S.preds.get(e.key);
  const en = S.enrich.get(e.key);
  const b = en?.odds?.books?.[0] ?? (en?.odds?.ot?.[0] ? { ...en.odds.ot[0], d: null } : null);
  const restObj = en
    ? (() => {
        const r = computeRest(e.ts, en.home, en.away, S.model.learned?.restWeight);
        return r.home.days != null || r.away.days != null ? { h: r.home.days, a: r.away.days } : null;
      })()
    : null;

  let predView: PredView | null = p ? ({ ...p.pick, status: p.status, retro: p.retro, clv: calcClv(p) } as PredView) : null;
  if (!predView) {
    const computed = en ? predict(e, en, S.model) : null;
    if (computed) {
      predView = {
        ...computed,
        status: e.state === "post" ? settle(e, computed) : "pending",
        retro: e.state === "post",
        clv: null,
      };
    } else {
      const quick = fallbackInstantPick(e, S.model);
      predView = quick ? { ...quick, clv: null } : null;
    }
  }

  return {
    ...rest,
    line: rest.line ?? (b ? { h: b.h, d: b.d, a: b.a, book: b.book } : null),
    rest: restObj,
    pred: predView,
  };
}

export function dayOf(e: Ev, now: number, expandTomorrow = false): Day | null {
  if (e.state === "in") return "live";
  const d = mskDay(e.ts) - mskDay(now);
  if (e.state === "post") return d >= -1 ? "past" : null;
  if (e.state !== "pre") return null;
  if (d === 0 || (d < 0 && now - e.ts < HOUR)) return "today";
  if (d === 1 || (expandTomorrow && d === 2)) return "tomorrow";
  return null;
}

const emptyCounts = (): Counts => ({ today: {}, tomorrow: {}, live: {}, past: {} });
const ALL_CATS: Cat[] = ["football", "hockey", "basketball", "tennis", "volleyball", "esports"];

export async function getSnapshot(partial = false): Promise<Snapshot> {
  await boot();
  await pullChanges().catch((e) => log("подгрузка:", String(e).slice(0, 200)));
  if (!S.snap || Date.now() - S.snap.at > 20_000) {
    const now = Date.now();
    const strictTomorrow = [...S.events.values()].filter((e) => e.kind === "sport" && e.state === "pre" && mskDay(e.ts) - mskDay(now) === 1).length;
    const expandTomorrow = strictTomorrow < QUOTA_TARGET;

    const counts = { sport: emptyCounts(), esport: emptyCounts() };
    const events: Ev[] = [];
    const bySportToday = Object.fromEntries(ALL_CATS.map((c) => [c, { events: 0, preds: 0 }])) as QuotaReport["bySportToday"];
    const bySportTomorrow = Object.fromEntries(ALL_CATS.map((c) => [c, { events: 0, preds: 0 }])) as QuotaReport["bySportTomorrow"];

    let todayEvents = 0;
    let todayPreds = 0;
    let tomorrowEvents = 0;
    let tomorrowPreds = 0;
    let withLine = 0;
    let withH2H20 = 0;
    let withH2HAny = 0;
    let noDataCount = 0;

    for (const e of S.events.values()) {
      const d = dayOf(e, now, expandTomorrow);
      if (!d) continue;
      const c = counts[e.kind][d];
      const k = e.kind === "sport" ? e.cat : e.game!;
      c.all = (c.all ?? 0) + 1;
      c[k] = (c[k] ?? 0) + 1;

      const v = view(e);
      events.push(v);

      if (d === "today" || d === "tomorrow" || d === "live") {
        const en = S.enrich.get(e.key);
        if (v.line || en?.odds) withLine++;
        if ((en?.h2h.length ?? 0) >= 20) withH2H20++;
        if ((en?.h2h.length ?? 0) > 0) withH2HAny++;
        if (!en || (!en.home.length && !en.away.length && !en.odds)) noDataCount++;
      }

      const hasPred = Boolean(v.pred);
      if (d === "today" || d === "live") {
        if (e.kind === "sport") {
          todayEvents++;
          if (hasPred) todayPreds++;
        }
        bySportToday[e.cat].events++;
        if (hasPred) bySportToday[e.cat].preds++;
      } else if (d === "tomorrow") {
        if (e.kind === "sport") {
          tomorrowEvents++;
          if (hasPred) tomorrowPreds++;
        }
        bySportTomorrow[e.cat].events++;
        if (hasPred) bySportTomorrow[e.cat].preds++;
      }
    }

    // Транзитивная сортировка: завершённые («Прошедшие») — СТРОГО от самых свежих завершившихся сверху вниз к старым!
    events.sort((a, b) => {
      const aPost = a.state === "post" ? 1 : 0;
      const bPost = b.state === "post" ? 1 : 0;
      if (aPost !== bPost) return aPost - bPost;
      if (aPost === 1) {
        const fa = a.finishedAt ?? a.ts;
        const fb = b.finishedAt ?? b.ts;
        return fb - fa || b.ts - a.ts;
      }
      return b.prio - a.prio || a.ts - b.ts;
    });

    const missingNotes: string[] = [];
    if (todayPreds < QUOTA_TARGET)
      missingNotes.push(`Сегодня сформировано ${todayPreds} из ${QUOTA_TARGET} прогнозов (доступно ${todayEvents} матчей)`);
    if (tomorrowPreds < QUOTA_TARGET)
      missingNotes.push(`Завтра сформировано ${tomorrowPreds} из ${QUOTA_TARGET} прогнозов (доступно ${tomorrowEvents} матчей)`);
    for (const f of S.failedFeeds) missingNotes.push(`Не отдал данные: ${f}`);

    const quota: QuotaReport = {
      target: QUOTA_TARGET,
      todayEvents,
      todayPreds,
      tomorrowEvents,
      tomorrowPreds,
      bySportToday,
      bySportTomorrow,
      withLine,
      withH2H20,
      withH2HAny,
      noDataCount,
      expandedWindow: expandTomorrow,
      missingNotes,
    };

    S.snap = { at: now, full: { now, syncedAt: S.syncedAt, esportsAt: S.esportsAt, events, counts, quota, stats: buildStats(now) } };
  }

  const { full } = S.snap;
  if (!partial) return full;
  const left: Record<string, number> = {};
  const events = full.events.filter((e: Ev) => {
    const k = `${e.kind}${dayOf(e, full.now, full.quota.expandedWindow)}`;
    const c = `${k}${e.game ?? e.cat}`;
    left[k] = (left[k] ?? 0) + 1;
    left[c] = (left[c] ?? 0) + 1;
    return left[k] <= 28 || left[c] <= 6;
  });
  return { ...full, events, partial: true };
}

function group<T>(xs: T[], f: (x: T) => string) {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(f(x), [...(m.get(f(x)) ?? []), x]);
  return m;
}

function buildStats(now: number): StatsView {
  const conf = [...S.preds.values()].filter((p) => p.published);
  const pub = conf.filter((p) => p.odds != null);
  const done = (r: Row) => r.status === "won" || r.status === "lost";
  const byTime = (a: Row, b: Row) => +(a.settledAt ?? a.commence) - +(b.settledAt ?? b.commence);
  const live = pub.filter((p) => !p.retro);
  const settled = live.filter(done).sort(byTime);
  const retro = pub.filter((p) => p.retro && done(p)).sort((a, b) => +a.commence - +b.commence);
  const wins = (r: Row[]) => r.filter((x) => x.status === "won").length;
  const profit = (r: Row) => (r.status === "lost" ? -STAKE : STAKE * ((r.odds ?? r.pick.fair) - 1));

  let bal = START_BANK;
  const curve = [bal, ...settled.map((r) => (bal += r.status === "won" ? STAKE : -STAKE))];
  const bankRow = (r: Row): BankRow => ({
    key: r.eventKey,
    home: r.home,
    away: r.away,
    homeLogo: r.homeLogo,
    awayLogo: r.awayLogo,
    label: r.pick.label,
    score: `${r.scoreHome}:${r.scoreAway}`,
    delta: r.status === "won" ? STAKE : -STAKE,
    at: +(r.settledAt ?? r.commence),
  });

  const evalPool = settled.length >= 5 ? settled : [...settled, ...retro];
  let brier: number | null = null;
  let logLoss: number | null = null;
  if (evalPool.length > 0) {
    let bs = 0;
    let ll = 0;
    for (const r of evalPool) {
      const y = r.status === "won" ? 1 : 0;
      const p = Math.min(0.99, Math.max(0.01, r.probability));
      bs += (p - y) ** 2;
      ll += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    }
    brier = Math.round((bs / evalPool.length) * 1000) / 1000;
    logLoss = Math.round((ll / evalPool.length) * 1000) / 1000;
  }

  const clvVals = evalPool.map(calcClv).filter((v): v is number => v != null);
  const avgClv = clvVals.length ? Math.round((clvVals.reduce((a, b) => a + b, 0) / clvVals.length) * 1000) / 10 : null;
  const edgeVals = pub.map((p) => p.pick.edge).filter((v): v is number => v != null);
  const evVals = pub.map((p) => p.pick.ev).filter((v): v is number => v != null);
  const avgEdge = edgeVals.length ? Math.round((edgeVals.reduce((a, b) => a + b, 0) / edgeVals.length) * 1000) / 10 : null;
  const avgEv = evVals.length ? Math.round((evVals.reduce((a, b) => a + b, 0) / evVals.length) * 1000) / 10 : null;

  const BUCKETS: [string, number, number][] = [
    ["1.20–1.30", 1.2, 1.3],
    ["1.30–1.45", 1.3, 1.45],
    ["1.45–1.60", 1.45, 1.6],
    ["1.60–1.78", 1.6, 1.8],
  ];
  const oddsBuckets: OddsBucketStat[] = BUCKETS.map(([range, lo, hi]) => {
    const sub = evalPool.filter((r) => (r.odds ?? 0) >= lo && (r.odds ?? 0) < (hi === 1.8 ? 99 : hi));
    const w = wins(sub);
    const net = sub.reduce((s, r) => s + (r.status === "won" ? r.odds! - 1 : -1), 0);
    return {
      range,
      n: sub.length,
      won: w,
      acc: sub.length ? Math.round((w / sub.length) * 100) : null,
      roi: sub.length ? Math.round((net / sub.length) * 1000) / 10 : null,
    };
  });

  // Аналитика отдыха команд: разрезы проходимости и предстоящие матчи с самым ярким перевесом по отдыху
  const advPool: Row[] = [];
  const eqPool: Row[] = [];
  const tiredPool: Row[] = [];
  for (const r of evalPool) {
    const en = S.enrich.get(r.eventKey);
    if (!en) continue;
    const rc = computeRest(+r.commence, en.home, en.away, S.model.learned.restWeight);
    if (rc.home.days == null || rc.away.days == null) continue;
    const dir = r.pick.sel === "1" || r.pick.sel === "1X" ? 1 : r.pick.sel === "2" || r.pick.sel === "X2" ? -1 : 0;
    if (dir === 0) {
      eqPool.push(r);
    } else {
      const myDiff = dir * (rc.home.days - rc.away.days);
      if (myDiff >= 1.2) advPool.push(r);
      else if (myDiff <= -1.2) tiredPool.push(r);
      else eqPool.push(r);
    }
  }

  const restBuckets: RestBucketStat[] = [
    {
      label: "Свежая команда (+1,5..+4 дн. отдыха)",
      sub: "соперник после выезда или B2B",
      n: advPool.length,
      won: wins(advPool),
      acc: advPool.length ? Math.round((wins(advPool) / advPool.length) * 100) : null,
      color: "#4ade80",
    },
    {
      label: "Равный календарный график",
      sub: "разница отдыха менее 1,2 дня",
      n: eqPool.length,
      won: wins(eqPool),
      acc: eqPool.length ? Math.round((wins(eqPool) / eqPool.length) * 100) : null,
      color: "#6cc6ff",
    },
    {
      label: "На фоне плотного графика / B2B",
      sub: "команда отдыхала меньше соперника",
      n: tiredPool.length,
      won: wins(tiredPool),
      acc: tiredPool.length ? Math.round((wins(tiredPool) / tiredPool.length) * 100) : null,
      color: "#f5a524",
    },
  ];

  const notableRest: RestMatchSample[] = [];
  for (const e of S.events.values()) {
    if (e.state !== "pre" || e.ts < now || e.ts > now + 36 * HOUR || e.kind !== "sport") continue;
    const en = S.enrich.get(e.key);
    if (!en) continue;
    const rc = computeRest(e.ts, en.home, en.away, S.model.learned.restWeight);
    if (rc.home.days != null && rc.away.days != null && Math.abs(rc.shiftPp) >= 0.8) {
      notableRest.push({
        key: e.key,
        league: e.league,
        home: e.home,
        away: e.away,
        homeLogo: e.homeLogo,
        awayLogo: e.awayLogo,
        homeDays: rc.home.days,
        awayDays: rc.away.days,
        shiftPp: rc.shiftPp,
      });
    }
  }
  notableRest.sort((a, b) => Math.abs(b.shiftPp) - Math.abs(a.shiftPp));

  const chartRetro = settled.length < 5;
  const src = (chartRetro ? retro : settled).slice(-34);
  const chart = src
    .map((r, i) => {
      const w = src.slice(Math.max(0, i - 4), i + 1);
      return {
        acc: Math.round((wins(w) / w.length) * 100),
        thr: CONFIG.thrBase,
        label: `${r.home} — ${r.away}`,
        won: r.status === "won",
      };
    })
    .slice(-30);

  const sports = (rs: Row[]) =>
    [...group(rs, (r) => r.sport)]
      .map(([name, r]) => ({ name, cat: r[0].cat, n: r.length, won: wins(r) }))
      .sort((a, b) => b.n - a.n);

  const es = conf.filter((r) => r.kind === "esport" && !r.retro && done(r));
  const esR = conf.filter((r) => r.kind === "esport" && r.retro && done(r));
  const esAll = [...es, ...esR];

  const missSrc = [...settled, ...(settled.some((r) => r.status === "lost") ? [] : retro)]
    .filter((r) => r.status === "lost")
    .reverse()
    .slice(0, 8);

  const misses = missSrc.map((r) => {
    const ev = S.events.get(r.eventKey);
    const en = S.enrich.get(r.eventKey);
    const rest = en ? computeRest(+r.commence, en.home, en.away, S.model.learned.restWeight) : null;
    const info = classifyMiss(r.cat as Cat, ev?.status ?? "", r.scoreHome ?? 0, r.scoreAway ?? 0, r.pick, rest);
    return {
      ...bankRow(r),
      league: r.league,
      p: r.probability,
      odds: r.odds,
      tag: info.tag,
      tagLabel: info.tagLabel,
      why: info.why,
      lesson: info.lesson,
      retro: r.retro,
    };
  });

  const adj = [...S.adj].sort((a, b) => +b.createdAt - +a.createdAt).slice(0, 5);
  const m = S.model;
  const lw = m.learned ?? freshLearned();
  const plattEntries = Object.entries(m.platt);
  const impact: string[] = [
    `Цикл самообучения обработал ${lw.trainedCount} завершённых матчей · вес отдыха B2B: ${(lw.restWeight * 100).toFixed(1).replace(".", ",")} п.п.`,
    `Фильтр валуя: p_model ≥ ${Math.round(CONFIG.pMin * 100)}%, кф ≥ ${CONFIG.oddsMin.toFixed(2)}, edge ≥ +${Math.round(CONFIG.edgeMin * 100)}%, EV ≥ +${Math.round(CONFIG.evMin * 100)}%; либо p ≥ ${Math.round(CONFIG.pStrong * 100)}% и EV ≥ +${Math.round(CONFIG.evStrong * 100)}%`,
    plattEntries.length
      ? `Platt-калибровка обучена по ${plattEntries.length} дисциплинам (точная подстройка хвостов вероятностей)`
      : `Вес стат-модели: ${Math.round(m.statWeight * 100)}% · вес no-vig линии: ${Math.round((1 - m.statWeight) * 100)}%`,
  ];
  for (const a of adj.slice(0, 2)) impact.push(`${a.component}: ${a.oldValue} → ${a.newValue} (${a.reason})`);

  const lessons = [
    `Учёт дней отдыха (B2B штраф до −${(lw.restWeight * 130).toFixed(1).replace(".", ",")} п.п.): команды со вторым матчем за 36 часов получают автоматическое снижение ожидаемого темпа.`,
    "Защита Huber-SOS (±13 п.п. к no-vig рынку): исключены ложные перевесы на форах при разном уровне прошлых соперников.",
    `Адаптивные множители результативности: футбол ×${(lw.goalScaleByCat.football ?? 1).toFixed(2)}, хоккей ×${(lw.goalScaleByCat.hockey ?? 1).toFixed(2)}, баскетбол ×${(lw.goalScaleByCat.basketball ?? 1).toFixed(2)}.`,
    "Каждый новый незаход автоматически классифицируется аналитиком и обновляет веса дисциплины и кривую Platt scaling.",
  ];

  return {
    at: now,
    total: live.length,
    won: wins(settled),
    lost: settled.length - wins(settled),
    pending: live.filter((r) => r.status === "pending").length,
    acc: settled.length ? Math.round((wins(settled) / settled.length) * 100) : null,
    bank: {
      start: START_BANK,
      stake: STAKE,
      now: bal,
      byOdds: Math.round(START_BANK + settled.reduce((s, r) => s + profit(r), 0)),
      curve: curve.slice(-120),
      last: settled.slice(-8).reverse().map(bankRow),
    },
    metrics: { brier, logLoss, avgClv, avgEdge, avgEv },
    oddsBuckets,
    restStats: {
      weightPp: Math.round(lw.restWeight * 1000) / 10,
      buckets: restBuckets,
      notable: notableRest.slice(0, 6),
    },
    chart,
    chartRetro,
    bySport: sports(settled),
    byMarket: (Object.keys(MARKET_NAME) as Market[]).map((k) => {
      const r = evalPool.filter((x) => x.market === k);
      return { market: k, n: r.length, won: wins(r), thr: m.thr[k] ?? CONFIG.thrBase };
    }),
    misses,
    lessons,
    adjustments: adj.map((a) => ({
      id: a.id,
      label: a.label,
      score: a.score,
      component: a.component,
      from: a.oldValue,
      to: a.newValue,
      reason: a.reason,
      at: +a.createdAt,
    })),
    retro: { n: retro.length, won: wins(retro), byOdds: Math.round(retro.reduce((s, r) => s + profit(r), 0)), bySport: sports(retro) },
    model: m,
    config: CONFIG,
    impact,
    esports: {
      n: es.length,
      won: wins(es),
      total: conf.filter((r) => r.kind === "esport" && !r.retro).length,
      avgOdds: esAll.length ? esAll.reduce((s, r) => s + (r.odds ?? r.pick.fair), 0) / esAll.length : null,
      retroN: esR.length,
      retroWon: wins(esR),
    },
  };
}

export async function runCronCycle() {
  await boot();
  if (SERVERLESS) {
    await backgroundPass(240_000, true);
  } else {
    await refreshDays([0, 1, 2, -1]);
    await Promise.all([analyseNext(0), analyseNext(1)]);
    await flush();
  }
  const snap = await getSnapshot(true);
  return {
    ok: true,
    syncedAt: snap.syncedAt,
    todayPreds: snap.quota.todayPreds,
    tomorrowPreds: snap.quota.tomorrowPreds,
    bank: snap.stats.bank.now,
  };
}
