import { readFileSync, writeFileSync } from "fs";
import { and, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import { db, hasDb } from "@/db";
import { adjustments, eventSnapshots, eventsCache, expresses, meta, predictions } from "@/db/schema";
import type {
  BankRow,
  CalibrationBucket,
  Cat,
  Counts,
  DayResult,
  Detail,
  Enrich,
  Ev,
  EvFull,
  Express,
  Game,
  Injury,
  Leader,
  Lineup,
  LineUnit,
  Market,
  ModelState,
  Odds,
  OddsBucketStat,
  Pick,
  PickStatus,
  PlayerChange,
  Player,
  PredView,
  QuotaReport,
  RecView,
  RestBucketStat,
  RestMatchSample,
  Snapshot,
  SourceCheck,
  SourceTag,
  SpecialLine,
  StatsView,
  TableRow,
  TennisProfile,
  SpecialsView,
} from "./types";
import { FS_SPORTS, fetchDay, fetchH2H, fetchIncidents, fetchInjuries, fetchLineups, fetchOdds, fetchPageRanks, fetchStats, fetchTable, photoUrl } from "./flashscore";
import { dayOf } from "./eventTiming";
import { tennisFaces } from "./eventPresentation";
import { isJapaneseBLeague, limitUpcomingBLeague } from "./leagueRules";
import { fillLeaderPhotos, lineupPhotoCandidates, uniqueLeaders } from "./leaders";
import { gameResult, mergeGameSources, recentGames } from "./game";
import { cornerTable, fetchBookOdds, fetchCornersOdds, findCornerRow, formAndH2H, hasFootballApi, parseBookOdds, type ApiMatch, type FormAndH2H } from "./footballapi";
import {
  alignLiveTennisMatch,
  applyLiveTennisMatch,
  applyLiveTennisResult,
  fetchLiveTennisMatch,
  fetchLiveTennisMatches,
  hasLiveTennisApi,
  liveTennisToEvent,
  type LiveTennisMatch,
  type LiveTennisStatus,
} from "./livetennisapi";
import { fetchSportScoreFixtures, sportScoreMatchToEvent } from "./sportscore";
import {
  remainingFootballExtraSlots,
  selectSportScoreFootballAdditions,
  sportScoreDatesForMskDay,
} from "./footballDiscovery";
import { alignSportScoreMatch, applySportScoreMetadata, usesSportScoreEnrich } from "./sportscoreFallback";
import {
  applyCombinedSportScoreMetadata,
  archiveEventForm,
  fetchCombinedSportScoreFallback,
  hasSportScoreFallbackContext,
  shouldKeepSportScoreFallback,
  sportScoreEventSport,
} from "./multiSourceFallback";
import { cornerRecordsFor, cornersExpectation, gradeBttsLines, gradeCornersLines, halfTimeExpectation, individualCornerLines, modelTotalLines, plausibleCorners, simpleExpectation, statAverages, teamCorners, type SimpleAvg, type TeamCorners } from "./corners";
import { check, pruneCache } from "./cache";
import { buildExpresses, expandExpressEvents, expressCandidateSummary, expressPickConfidence, expressStats, finishLegs, LEGS, pickFactors, settleExpress, type ExpressBuildAttempt, type ExpressEvent } from "./express";
import { isCurrentOrTomorrowDayExpress, isDailyExpressWindow, isExpressKind, isStalePendingExpress, isSuperExpress, sortExpressesForDisplay } from "./expressOrder";
import { buildSuperBatch, SUPER_EXPRESS_KINDS, SUPER_EXPRESS_LEGS, SUPER_EXPRESS_RULES, SUPER_LUCK_LEG_COUNTS, SUPER_LUCK_MAX_LEGS, SUPER_LUCK_MIN_COMBINED_ODDS, SUPER_LUCK_MIN_LEGS, validSuperExpress, type SuperExpressBatchResult, type SuperExpressKind } from "./superExpress";
export { isDailyExpressWindow } from "./expressOrder";
import { basketNews, nbaSeasonLeaders, rosterFive } from "./impact";
import { backupInjuries } from "./sources";
import { canJudge, isNcaa, joinChecks, loadSquads, predictLineup, predictLosses, recentLeaders, type Squad } from "./squad";
import {
  dailyFaceoffTeam,
  espnSlugFor,
  espnInjuries,
  espnOddsFallback,
  espnStates,
  fetchStandingsEspn,
  fetchTennisRanks,
  isKhl,
  isNba,
  isNhl,
  khlFallbackLineup,
  officialLeaders,
  resolveTeamColors,
  theOddsApiLookup,
} from "./leagues";
import { LP_WIKIS, dotaRoster, dotaTeams, lolRosters, wikiRosters, fetchDotaSeries, fetchLeaguepedia, fetchLiquipedia } from "./esports";
import { dedupeEsportsEvents, type EsportsDedupResult, type EsportsPredictionIdentity } from "./esportsDedup";
import { hasMovioddsApi, movioddsLookup } from "./moviodds";
import { hasOddsPapiApi, oddspapiLookup } from "./oddspapi";
import { eventDisplayOdds, hasOddsLines, mergeOdds } from "./odds";
import {
  CAT_RU,
  CONFIG,
  MARKET_NAME,
  classifyMiss,
  computeLiveProb,
  computeRest,
  fitPlatt,
  freshLearned,
  freshModel,
  learnFromOutcome,
  noVig,
  notPlayed,
  PLATT_MIN,
  predict,
  settle,
  statModel,
} from "./model";
import { countryFlagUrl, norm, sleep, teamPalette } from "./http";
import { kitForTeam } from "./kits";
import { TM_VALUES_UPDATED, findPlayerValue, formatEurValue, teamSquadValueLabel } from "./playerValues";

type Row = Omit<typeof predictions.$inferSelect, "pick" | "id"> & { pick: Pick };

interface State {
  boot: Promise<void> | null;
  events: Map<string, EvFull>;
  /** Legacy esports keys which point at the canonical card/prediction key. */
  esportsAliases: Map<string, string>;
  enrich: Map<string, Enrich>;
  tried: Map<string, number>;
  detail: Map<string, Detail>;
  detailJobs: Map<string, Promise<Detail | null>>;
  preds: Map<string, Row>;
  adj: (typeof adjustments.$inferSelect)[];
  model: ModelState;
  dirty: Set<string>;
  tables: Map<string, { at: number; rows: TableRow[]; source?: string }>;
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
  express: Map<string, Express>;
  /** Полное восстановление БД обязательно для daily apply: без него нельзя
   *  судить о существующих карточках и доступных событиях. */
  storageRestored: boolean;
  storageError: string | null;
}

const g = globalThis as typeof globalThis & { __prognoz6?: State };
const S: State = (g.__prognoz6 ??= {
  boot: null,
  events: new Map(),
  esportsAliases: new Map(),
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
  express: new Map(),
  storageRestored: false,
  storageError: null,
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
const LOCAL_DUMP = "/tmp/prognoz-v7-cache.json";

const mskDay = (t: number) => Math.floor((t + 3 * HOUR) / DAY);
const log = (...a: unknown[]) => console.log("[прогноз]", ...a);
const touch = () => {
  S.snap = null;
};

function esportsPredictionIdentities(): EsportsPredictionIdentity[] {
  return [...S.preds.values()].map((row) => ({
    eventKey: row.eventKey,
    status: row.status,
    retro: row.retro,
    published: row.published,
    pickIdentity: row.pick
      ? `${row.pick.market}:${row.pick.sel}:${row.pick.line ?? "null"}:${row.pick.unit ?? "null"}`
      : undefined,
  }));
}

/** Rows which still represent a distinct fixture; alias rows remain stored for audit/express history. */
function canonicalPredictionRows(): Row[] {
  return [...S.preds.values()].filter((row) => !S.esportsAliases?.has(row.eventKey));
}

function applyEsportsDedup(result: EsportsDedupResult, incomingKeys?: Set<string>) {
  let changed = false;
  for (const event of result.canonical) {
    const old = S.events.get(event.key);
    if (!old || JSON.stringify(old) !== JSON.stringify(event)) {
      S.events.set(event.key, event);
      changed = true;
    }
  }
  if (incomingKeys) {
    for (const key of incomingKeys) S.dirty.add(result.aliases.get(key) ?? key);
  }
  // A canonical key can change when the newer row owns the original forecast.
  // Reuse existing analytics without deleting the old alias or its history.
  for (const [alias, canonical] of result.aliases) {
    if (!S.enrich.has(canonical) && S.enrich.has(alias)) {
      S.enrich.set(canonical, S.enrich.get(alias)!);
      changed = true;
    }
    if (!S.detail.has(canonical) && S.detail.has(alias)) {
      S.detail.set(canonical, S.detail.get(alias)!);
      changed = true;
    }
  }
  const oldAliases = S.esportsAliases ?? new Map<string, string>();
  const aliasesChanged = oldAliases.size !== result.aliases.size ||
    [...result.aliases].some(([key, value]) => oldAliases.get(key) !== value);
  if (aliasesChanged) {
    S.esportsAliases = result.aliases;
    changed = true;
  }
  if (changed) touch();
}

/** Recompute aliases in memory only; no database row or settled forecast is deleted. */
function reconcileEsportsEvents() {
  S.esportsAliases ??= new Map<string, string>();
  const events = [...S.events.values()].filter((event) => event.kind === "esport");
  const result = dedupeEsportsEvents(events, esportsPredictionIdentities());
  applyEsportsDedup(result);
}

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
  }
  // Поле из старых записей: перечисляло источники, к которым расчёт не обращался
  delete (e as { calcSource?: string }).calcSource;
  if (e.cat === "tennis" && !e.homeFlag) e.homeFlag = countryFlagUrl("Мир");
  if (e.cat === "tennis" && !e.awayFlag) e.awayFlag = countryFlagUrl("Мир");
  tennisFaces(e);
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
  if (!books.length && !ot.length && !dc.length && !totals.length && !btts.length && !hcps.length) return null;
  return { books, ot, dc, btts, totals, hcps, source: o.source };
}

function sanitizeEnrich(raw?: Enrich | null): Enrich | null {
  if (!raw) return null;
  return {
    at: raw.at ?? 0,
    home: recentGames(raw.home, Number.MAX_SAFE_INTEGER),
    away: recentGames(raw.away, Number.MAX_SAFE_INTEGER),
    h2h: recentGames(raw.h2h, Number.MAX_SAFE_INTEGER),
    odds: sanitizeOdds(raw.odds),
    // undefined is significant: it identifies a legacy cache record whose
    // single odds object was also the model input.
    modelOdds: raw.modelOdds === undefined ? undefined : sanitizeOdds(raw.modelOdds),
    sportScoreOdds: raw.sportScoreOdds === undefined ? undefined : sanitizeOdds(raw.sportScoreOdds),
    oddspapiOdds: raw.oddspapiOdds === undefined ? undefined : sanitizeOdds(raw.oddspapiOdds),
    oddsChecks: Array.isArray(raw.oddsChecks) ? raw.oddsChecks : undefined,
    injuries: raw.injuries
      ? {
          home: Array.isArray(raw.injuries.home) ? raw.injuries.home : [],
          away: Array.isArray(raw.injuries.away) ? raw.injuries.away : [],
        }
      : null,
    injurySource: raw.injurySource ?? { name: "Flashscore", status: "no_data" },
    injuryChecks: Array.isArray(raw.injuryChecks) ? raw.injuryChecks : undefined,
    formChecks: Array.isArray(raw.formChecks) ? raw.formChecks : undefined,
    impact: raw.impact ?? null,
    rating: raw.rating ?? null,
    standing: raw.standing ?? null,
    apiMatches:
      raw.apiMatches && Array.isArray(raw.apiMatches.home) && Array.isArray(raw.apiMatches.away)
        ? { home: raw.apiMatches.home, away: raw.apiMatches.away }
        : null,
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
    CREATE INDEX IF NOT EXISTS predictions_commence_idx ON predictions (commence);
    CREATE INDEX IF NOT EXISTS adjustments_created_at_idx ON adjustments (created_at);
    CREATE TABLE IF NOT EXISTS expresses (
      id text PRIMARY KEY, day integer NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'pending',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS source_cache (key text PRIMARY KEY, value jsonb NOT NULL, expires timestamptz NOT NULL);
    CREATE TABLE IF NOT EXISTS event_snapshots (event_id text PRIMARY KEY, status text NOT NULL, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS visits (
      day integer NOT NULL, ip_hash text NOT NULL, views integer NOT NULL DEFAULT 1,
      first_seen timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (day, ip_hash));
    CREATE INDEX IF NOT EXISTS visits_day_idx ON visits (day);
  `);
}

// restore() не качает колонку detail: тяжёлые карточки пересобираются лениво
// через loadDetail, а не таскаются при каждом холодном старте.
type EventRow = Omit<typeof eventsCache.$inferSelect, "detail" | "updatedAt"> & {
  detail?: typeof eventsCache.$inferSelect["detail"];
};
type PredRow = typeof predictions.$inferSelect;


/** Ранг состояния события: pre < in < post/off. Состояние никогда не откатывается. */
const stateRank = (s: EvFull["state"]) => (s === "in" ? 1 : s === "pre" ? 0 : 2);
const esportsStateRank = (s: EvFull["state"]) => (s === "off" ? 3 : s === "post" ? 2 : s === "in" ? 1 : 0);
const esportsCancelled = (e: EvFull) =>
  e.state === "off" || (e.state === "post" && /^(?:Отказ|Неявка|Тех)/i.test(e.status ?? ""));
const eventRank = (e: EvFull) => (e.kind === "esport" ? esportsStateRank(e.state) : stateRank(e.state));
/** Суммарный счёт: голы/очки/результат никогда не уменьшаются — счёт не откатывается. */
const scoreTotal = (e: EvFull) => (e.hs ?? -1) + (e.as ?? -1);

function applyRows(evs: EventRow[], preds: PredRow[]) {
  for (const r of evs) {
    const existing = S.events.get(r.key);
    const cleanEv = sanitizeEv(r.payload as EvFull);
    // Чужая запись из БД может быть старше локального лайва: не откатываем
    // состояние и счёт (внутри одного состояния «in» старый 1:0 не должен
    // затирать свежий 2:0 с другого экземпляра).
    const terminalScoreConflict = Boolean(
      existing?.kind === "esport" && cleanEv.kind === "esport" &&
      (existing.state === "post" || existing.state === "off") &&
      (cleanEv.state === "post" || cleanEv.state === "off") &&
      existing.hs != null && existing.as != null && cleanEv.hs != null && cleanEv.as != null &&
      (existing.hs !== cleanEv.hs || existing.as !== cleanEv.as),
    );
    const terminalConflict = Boolean(
      existing?.kind === "esport" && cleanEv.kind === "esport" &&
      (existing.state === "post" || existing.state === "off") &&
      (cleanEv.state === "post" || cleanEv.state === "off") &&
      (esportsCancelled(existing) !== esportsCancelled(cleanEv) || terminalScoreConflict),
    );
    const stale =
      Boolean(existing) &&
      (terminalConflict ||
        eventRank(existing!) > eventRank(cleanEv) ||
        (eventRank(existing!) === eventRank(cleanEv) && scoreTotal(existing!) > scoreTotal(cleanEv)));
    const evForDetail = stale ? existing! : cleanEv;
    // An older instance may have saved the Flashscore payload before the
    // LiveTennisAPI id was attached. Keep the key on whichever snapshot wins.
    const ltaId = existing?.ltaId ?? cleanEv.ltaId;
    if (ltaId != null) evForDetail.ltaId ??= ltaId;
    // Provider ids are server-side metadata, not Flashscore refs. Preserve them
    // when an older database snapshot wins a concurrent refresh.
    if (existing?.sportScoreId && !evForDetail.sportScoreId) evForDetail.sportScoreId = existing.sportScoreId;
    if (existing?.sportScoreSlug && !evForDetail.sportScoreSlug) evForDetail.sportScoreSlug = existing.sportScoreSlug;
    if (existing?.sportScoreUrl && !evForDetail.sportScoreUrl) evForDetail.sportScoreUrl = existing.sportScoreUrl;
    if (existing?.oddspapiFixtureId) {
      cleanEv.oddspapiFixtureId ??= existing.oddspapiFixtureId;
      evForDetail.oddspapiFixtureId ??= existing.oddspapiFixtureId;
    }
    // Legacy cache rows predate esportsMatchId. Do not erase a stable provider
    // ID when another instance writes the older payload shape back.
    if (existing?.esportsMatchId) {
      cleanEv.esportsMatchId ??= existing.esportsMatchId;
      evForDetail.esportsMatchId ??= existing.esportsMatchId;
    }
    if (!stale) S.events.set(r.key, cleanEv);
    const cleanEn = sanitizeEnrich(r.enrich as Enrich | null);
    if (cleanEn) S.enrich.set(r.key, cleanEn);
    if (r.detail) {
      const rawDet = r.detail as Partial<Detail>;
      // Пересобираем недостающие поля detail (rest, chains, sanitizeEnrich), чтобы старые записи никогда не вызывали ошибок
      if (rawDet.rest && Array.isArray(rawDet.recommendations) && rawDet.colors) {
        S.detail.set(r.key, {
          ...baseDetail(evForDetail, cleanEn),
          ...rawDet,
          enrich: cleanEn,
        });
      }
    }
  }
  for (const p of preds) S.preds.set(p.eventKey, { ...(p as Row), closeOdds: p.closeOdds ?? null });
  reconcileEsportsEvents();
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

/** Подтягивает из БД изменения других экземпляров: события, новые и рассчитанные прогнозы. */
async function pullChanges() {
  if (!SERVERLESS || !hasDb || Date.now() - S.pulledAt < 25_000) return;
  // БД недоступна — пропускаем подгрузку и работаем с локальным состоянием.
  // Раньше исключение здесь убивало весь backgroundPass до сбора матчей.
  try {
    await pullChangesInner();
  } catch (e) {
    log("подгрузка из БД не удалась:", String(e).slice(0, 160));
  }
}

async function pullChangesInner() {
  const since = new Date(S.pulledAt - 30_000);
  S.pulledAt = Date.now();
  const evs = await db.select().from(eventsCache).where(gt(eventsCache.updatedAt, since));
  const keys = evs.map((e) => e.key);
  const [preds, recentPreds, adj, m, exp, expressIds] = await Promise.all([
    keys.length ? db.select().from(predictions).where(inArray(predictions.eventKey, keys)) : Promise.resolve([] as PredRow[]),
    // Финиш меняет predictions, но не обязательно events_cache. Отдельно
    // подтягиваем новые и только что рассчитанные строки, иначе банк и
    // дневные won/lost/pending на другом экземпляре останутся старыми.
    db.select().from(predictions).where(or(gt(predictions.settledAt, since), gt(predictions.createdAt, since))),
    db.select().from(adjustments).where(gt(adjustments.createdAt, since)),
    db.select().from(meta).where(inArray(meta.key, ["model_v6", "sync"])),
    db.select().from(expresses).where(gt(expresses.updatedAt, since)),
    // Экспрессы — небольшая таблица. Полный список ID нужен, чтобы удаления
    // распространялись на другие serverless-инстансы, а не только новые записи и обновления.
    db.select({ id: expresses.id }).from(expresses),
  ]);
  const remoteExpressIds = new Set(expressIds.map((x) => x.id));
  let removedExpressCount = 0;
  for (const id of [...S.express.keys()]) {
    if (!remoteExpressIds.has(id)) {
      S.express.delete(id);
      removedExpressCount++;
    }
  }
  for (const x of exp) S.express.set(x.id, x.payload as Express);
  // Ещё не сохранённые собственные изменения событий не затираем.
  applyRows(evs.filter((e) => !S.dirty.has(e.key)), []);
  const applyPrediction = (p: PredRow, allowPendingUpdate: boolean) => {
    const current = S.preds.get(p.eventKey);
    // Не переписываем уже завершённую локальную историю старой строкой БД.
    if (current && current.status !== "pending" && current.status !== p.status) return;
    // Для недавно созданных pending-строк достаточно знать, что они есть;
    // обновление существующего pending делаем только через изменённое событие.
    if (current?.status === "pending" && p.status === "pending" && !allowPendingUpdate) return;
    S.preds.set(p.eventKey, { ...(p as Row), closeOdds: p.closeOdds ?? null });
  };
  for (const p of preds) applyPrediction(p, true);
  for (const p of recentPreds) applyPrediction(p, false);
  // Adjustments — журнал: подтягиваем только новые, а не всю таблицу каждые 25 с
  const adjIds = new Set(S.adj.map((a) => a.id));
  for (const a of adj) if (!adjIds.has(a.id)) S.adj.push(a);
  applyModel(m.find((x) => x.key === "model_v6")?.value as ModelState | undefined);
  const sync = m.find((x) => x.key === "sync")?.value as SyncMeta | undefined;
  if (sync) applySync(sync);
  reconcileEsportsEvents();
  if (evs.length || preds.length || recentPreds.length || exp.length || adj.length || removedExpressCount > 0) touch();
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
      for (const [k, v] of raw.express ?? []) S.express.set(k, v);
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
    reconcileEsportsEvents();
    return;
  }
  const since = new Date(Date.now() - 8 * DAY);
  // Не запускаем шесть запросов одновременно на пуле max: 1. Очередь на одном
  // соединении вместе с query_timeout могла ронять restore и оставлять
  // serverless-инстанс с пустой памятью, хотя БД и существующие карточки целы.
  const evs = await db
    .select({ key: eventsCache.key, commence: eventsCache.commence, payload: eventsCache.payload, enrich: eventsCache.enrich })
    .from(eventsCache)
    .where(gt(eventsCache.commence, since));
  const preds = await db.select().from(predictions).where(gt(predictions.commence, since));
  const adj = await db.select().from(adjustments).orderBy(desc(adjustments.createdAt)).limit(20);
  const m = await db.select().from(meta);
  const exp = await db.select().from(expresses);
  // Старые прогнозы нужны только для накопительной статистики: качаем тонкую
  // проекцию без тяжёлого pick JSONB (recs, факторы, superseded). Остальные
  // поля pick (label, sel, edge, ev, firstOdds…) сохранены для buildStats.
  const oldPreds = await db
    .select({
        eventKey: predictions.eventKey, kind: predictions.kind, cat: predictions.cat, sport: predictions.sport,
        league: predictions.league, home: predictions.home, away: predictions.away,
        homeLogo: predictions.homeLogo, awayLogo: predictions.awayLogo, commence: predictions.commence,
        market: predictions.market, probability: predictions.probability, odds: predictions.odds,
        closeOdds: predictions.closeOdds, published: predictions.published, retro: predictions.retro,
        status: predictions.status, scoreHome: predictions.scoreHome, scoreAway: predictions.scoreAway,
        settledAt: predictions.settledAt, createdAt: predictions.createdAt,
        pickSel: sql<string>`${predictions.pick} ->> 'sel'`,
        pickLabel: sql<string>`${predictions.pick} ->> 'label'`,
        pickLine: sql<number | null>`(${predictions.pick} ->> 'line')::double precision`,
        pickUnit: sql<string | null>`${predictions.pick} ->> 'unit'`,
        pickP: sql<number>`(${predictions.pick} ->> 'p')::double precision`,
        pickPStat: sql<number | null>`(${predictions.pick} ->> 'pStat')::double precision`,
        pickNoVigP: sql<number | null>`(${predictions.pick} ->> 'noVigP')::double precision`,
        pickOdds: sql<number | null>`(${predictions.pick} ->> 'odds')::double precision`,
        pickOpenOdds: sql<number | null>`(${predictions.pick} ->> 'openOdds')::double precision`,
        pickFirstOdds: sql<number | null>`(${predictions.pick} ->> 'firstOdds')::double precision`,
        pickBook: sql<string | null>`${predictions.pick} ->> 'book'`,
        pickFair: sql<number>`(${predictions.pick} ->> 'fair')::double precision`,
        pickEdge: sql<number | null>`(${predictions.pick} ->> 'edge')::double precision`,
        pickEv: sql<number | null>`(${predictions.pick} ->> 'ev')::double precision`,
        pickScore: sql`${predictions.pick} -> 'score'`,
      })
    .from(predictions)
    .where(lt(predictions.commence, since));
  applyRows(evs, preds);
  for (const o of oldPreds) {
    S.preds.set(o.eventKey, {
      eventKey: o.eventKey, kind: o.kind, cat: o.cat, sport: o.sport, league: o.league,
      home: o.home, away: o.away, homeLogo: o.homeLogo, awayLogo: o.awayLogo,
      commence: o.commence, market: o.market as Market, probability: o.probability,
      odds: o.odds, closeOdds: o.closeOdds, published: o.published, retro: o.retro,
      status: o.status as PickStatus, scoreHome: o.scoreHome, scoreAway: o.scoreAway,
      settledAt: o.settledAt, createdAt: o.createdAt,
      pick: {
        market: o.market as Market, sel: o.pickSel, label: o.pickLabel, line: o.pickLine,
        unit: (o.pickUnit as LineUnit | null) ?? null, p: o.pickP, pStat: o.pickPStat,
        noVigP: o.pickNoVigP, odds: o.pickOdds, openOdds: o.pickOpenOdds, firstOdds: o.pickFirstOdds,
        book: o.pickBook, fair: o.pickFair, edge: o.pickEdge, ev: o.pickEv,
        published: o.published, score: (o.pickScore as [number, number] | null) ?? null,
        factors: [], why: "", pMarket: o.pickNoVigP,
      },
    });
  }
  for (const x of exp) S.express.set(x.id, x.payload as Express);
  S.adj = adj;
  applyModel(m.find((x) => x.key === "model_v6")?.value as ModelState | undefined);
  const sync = m.find((x) => x.key === "sync")?.value as SyncMeta | undefined;
  if (sync) applySync(sync);
  reconcileEsportsEvents();
  S.pulledAt = Date.now();
}

/** Сохранение служебных меток — best-effort: недоступная БД не должна ронять сбор данных. */
async function setMeta(key: string, value: unknown) {
  if (!hasDb) return;
  await db
    .insert(meta)
    .values({ key, value })
    .onConflictDoUpdate({ target: meta.key, set: { value, updatedAt: new Date() } })
    .catch(() => {});
}

export function boot(): Promise<void> {
  let p: Promise<void> | undefined;
  p = S.boot ??= (async () => {
    // Хранение — ускоритель, а не единственная опора: если БД недоступна (Neon спит,
    // нет DATABASE_URL, сеть упала), продолжаем в памяти и соберём данные заново.
    // Раньше исключение здесь роняло каждый маршрут, пока БД не оживёт.
    let storageOk = true;
    try {
      await ensureSchema();
      await restore();
      S.storageRestored = true;
      S.storageError = null;
    } catch (e) {
      storageOk = false;
      S.storageRestored = false;
      S.storageError = String(e).slice(0, 300);
      log("хранение недоступно, работаем в памяти:", S.storageError.slice(0, 160));
    }
    reconcileEsportsEvents();
    log(`восстановлено событий: ${S.events.size}, прогнозов: ${S.preds.size}`);
    const today = mskDay(Date.now());
    const have = [...S.events.values()].filter((e) => mskDay(e.ts) === today).length;
    if (SERVERLESS && have >= 20) {
      // Даже при наличии памяти не кэшируем неудачное восстановление БД:
      // следующий daily apply должен повторить restore, а не молча работать
      // с неполным состоянием.
      if (!storageOk && S.boot === p) S.boot = null;
      return;
    }
    const first = refreshDays([0, 1, 2, -1]).catch((e) => log("первый сбор:", String(e)));
    if (have < 20) await Promise.race([first, sleep(22_000)]);
    // Без БД аналитика не сохраняется между экземплярами: прогреваем хотя бы
    // часть прогнозов до первого ответа, чтобы сайт не был пустым при входе.
    if (SERVERLESS && have < 20) {
      await Promise.race([
        Promise.all([0, 1, 2].map((i) => analyseNext(i, Date.now() + 12_000))),
        sleep(12_000),
      ]).catch(() => {});
    }
    if (!SERVERLESS) void loops(first);
    // БД была недоступна: не кэшируем boot навсегда, чтобы следующий запрос
    // попытался восстановить архив заново, как только БД оживёт.
    if (!storageOk && S.boot === p) S.boot = null;
  })().catch((e) => {
    S.boot = null;
    throw e;
  });
  return p;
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
    const doneRows = canonicalPredictionRows()
      .filter((r) => (r.status === "won" || r.status === "lost") && !r.pick.lowConf && rowPredictionAllowed(r))
      .sort((a, b) => +a.commence - +b.commence);
    for (const r of doneRows) {
      const en = S.enrich.get(r.eventKey);
      const rest = en ? computeRest(+r.commence, en.home, en.away, S.model.learned.restWeight) : null;
      const ev = S.events.get(r.eventKey);
      learnFromOutcome(S.model, r.cat as Cat, r.pick, r.scoreHome ?? 0, r.scoreAway ?? 0, r.status === "won", rest, ev?.leagueKey, ev?.league ?? r.league);
    }
    if (doneRows.length > 0) await setMeta("model_v6", S.model);
  }
}

/** Право на проход: атомарная запись в БД, чтобы параллельные экземпляры функции не делали одну работу дважды. */
async function claimPass(every: number, hold = 0): Promise<boolean> {
  if (Date.now() - S.passAt < every) return false;
  S.passAt = Date.now();
  if (!hasDb) return true;
  // Длинный проход планировщика бронирует время вперёд, чтобы посетители не запускали параллельный.
  // Нет БД — полагаемся на локальный троттлинг через S.passAt и пропускаем проход.
  try {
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
  } catch {
    return true;
  }
}

/**
 * Лимит B.League относится к upcoming-расчёту, а не к архиву. Для direct detail
 * и старых pending-records нужна та же проверка, что и для списка и очереди.
 */
function bLeaguePredictionAllowed(ev: EvFull, now = Date.now()): boolean {
  if (!isJapaneseBLeague(ev) || ev.state !== "pre") return true;
  const events = [...S.events.values()];
  if (!events.some((item) => item.key === ev.key)) events.push(ev);
  return limitUpcomingBLeague(events, now).some((item) => item.key === ev.key);
}

/** SportScore is supplementary display data, never a second model input. */
const isSportScoreOnly = (ev: EvFull) => ev.source === "SportScore";
const canComputePrediction = (ev: EvFull, en?: Enrich | null) => !isSportScoreOnly(ev) && !usesSportScoreEnrich(en);

function rowPredictionAllowed(row: { eventKey: string }): boolean {
  const ev = S.events.get(row.eventKey);
  return !ev || bLeaguePredictionAllowed(ev);
}

function visibleExpresses(): Express[] {
  // Уже опубликованная карточка остаётся в истории, даже если текущий лимит
  // upcoming B.League исключил её ногу. Новую генерацию фильтруем отдельно ниже.
  return [...S.express.values()];
}

/** Открытые обычные карточки не включают pending предыдущего МСК-дня. */
function activeExpresses(now = Date.now()): Express[] {
  return visibleExpresses().filter((x) => !isSuperExpress(x) && !isStalePendingExpress(x, now));
}

/** Super-карточки — отдельная коллекция: их добавление не меняет обычный отбор. */
function activeSuperExpresses(now = Date.now()): Express[] {
  return visibleExpresses().filter((x) => isSuperExpress(x) && !isStalePendingExpress(x, now));
}

async function dropPendingPrediction(ev: EvFull): Promise<void> {
  const old = S.preds.get(ev.key);
  if (!old || old.status !== "pending") return;
  S.preds.delete(ev.key);
  if (hasDb)
    await db.delete(predictions).where(and(eq(predictions.eventKey, ev.key), eq(predictions.status, "pending"))).catch(() => {});
  touch();
}

/** Один ограниченный по времени проход конвейера для Vercel/Netlify: счёт, расписание, киберспорт, анализ матчей. */
/** После обновления модели ещё не начавшиеся матчи пересчитываем сразу по собранным данным, не дожидаясь их очереди. */
async function repickOutdated(deadline: number) {
  reconcileEsportsEvents();
  // Пересчёт всех ожидающих прогнозов, посчитанных до смены версии или
  // ревизии правил: старые дыры (котировка вместо статистики, тоталы сетов
  // по рынку) должны исчезнуть, а не жить до старта матча.
  const list = canonicalPredictionRows().filter((r) => {
    const ev = S.events.get(r.eventKey);
    const hidden = Boolean(ev && !bLeaguePredictionAllowed(ev));
    return (
      r.status === "pending" &&
      (hidden || (+r.commence > Date.now() && (r.pick.modelVer !== CONFIG.modelVersion || (r.pick.rulesRev ?? 0) < CONFIG.rulesRev)))
    );
  });
  let i = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (i < list.length && Date.now() < deadline) {
        const key = list[i++].eventKey;
        const [ev, en] = [S.events.get(key), S.enrich.get(key)];
        if (ev && !bLeaguePredictionAllowed(ev)) {
          await dropPendingPrediction(ev);
          continue;
        }
        if (ev && en) await applyPick(ev, en, undefined, true).catch((e) => log("пересчёт:", String(e).slice(0, 120)));
      }
    }),
  );
  if (list.length) touch();
}

export async function backgroundPass(budget = PASS_BUDGET, force = false): Promise<void> {
  if (!SERVERLESS) return;
  const deadline = Date.now() + budget;
  try {
    await boot();
    if (await claimPass(force ? 0 : PASS_EVERY, Math.max(0, budget - PASS_BUDGET))) {
      await pullChanges().catch((e) => log("подгрузка:", String(e).slice(0, 160)));
      // Каждый этап изолирован: сбой одного (БД, источник) не должен останавливать сбор матчей
      if (Date.now() - S.worldAt > 3 * HOUR) await refreshDays([0, 1, 2, -1]).catch((e) => log("сбор расписания:", String(e).slice(0, 160)));
      else if (Date.now() - S.syncedAt > 60_000) await refreshLive().catch((e) => log("лайв:", String(e).slice(0, 160)));
      if ((S.model.learned?.trainedCount ?? 0) === 0) await trainFromArchive().catch(() => {});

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
      await repickOutdated(Math.min(deadline, Date.now() + 25_000)).catch(() => {});
      await manageExpresses().catch(() => {});
      const work = Promise.all([wiki(), rankWorker(deadline), ...[0, 1, 2, 3, 4].map(worker)]).finally(() => {
        working = false;
      });
      await Promise.all([work, live()]);
      await manageExpresses().catch(() => {});
      await prune().catch(() => {});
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
  const visible = new Set(limitUpcomingBLeague([...S.events.values()], Date.now()).map((e) => e.key));
  for (const [k, en] of S.enrich) {
    const e = S.events.get(k);
    if (e?.kind === "sport" && visible.has(e.key)) await applyPick(e, en);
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
  void forever("рейтинги", 60_000, () => rankWorker());
  void forever("экспрессы", 60_000, manageExpresses);
  for (let i = 0; i < 5; i++) void forever(`конвейер-${i}`, 900, () => analyseNext(i));
  void forever("сохранение", 15_000, flush);
  void forever("уборка", HOUR, prune);
}

// ---------- Дедупликация и сбор расписания ----------

function dedupSig(e: EvFull): string {
  const pair = [norm(e.home).slice(0, 14), norm(e.away).slice(0, 14)].join("|");
  return `${e.cat}:${mskDay(e.ts)}:${pair}`;
}

function mergeEsports(incoming: EvFull[]) {
  if (!incoming.length) return;
  // The dedupe input is existing rows first and incoming rows second. A stale
  // same-key payload must not win merely because it was appended last.
  const safeIncoming = incoming.filter((event) => {
    const old = S.events.get(event.key);
    if (!old || old.kind !== "esport") return true;
    const oldRank = esportsStateRank(old.state);
    const nextRank = esportsStateRank(event.state);
    if (oldRank > nextRank) return false;
    return oldRank !== nextRank || scoreTotal(old) <= scoreTotal(event);
  });
  const existing = [...S.events.values()].filter((event) => event.kind === "esport");
  const result = dedupeEsportsEvents([...existing, ...safeIncoming], esportsPredictionIdentities());
  // Keep the canonical key stable when a timestamped Liquipedia row moves.
  // Only the canonical event is written on the next normal cache flush; old
  // rows and their settled predictions are deliberately left untouched.
  applyEsportsDedup(result, new Set(safeIncoming.map((event) => event.key)));
}

function merge(list: EvFull[]) {
  const sanitized = list.map(sanitizeEv);
  const esports = sanitized.filter((event) => event.kind === "esport");
  const bySig = new Map<string, string>();
  for (const [k, existing] of S.events) {
    if (existing.kind === "sport") bySig.set(dedupSig(existing), k);
  }
  for (const e of sanitized) {
    if (e.kind === "esport") continue;
    const dupKey = e.kind === "sport" ? bySig.get(dedupSig(e)) : undefined;
    const key = dupKey ?? e.key;
    // Флаг фида запаздывает, но счёт уже есть и старт прошёл — это лайв
    if (e.state === "pre" && e.hs != null && e.as != null && Date.now() > e.ts + 5 * 60_000) {
      e.state = "in";
      e.status = e.status || "Идёт";
    }
    const old = S.events.get(key);
    if (old) {
      // A secondary fallback must never replace an event backed by a primary
      // source and discard its ref/enrichment. SportScore is insertion-only in
      // this merge; matched metadata is handled by syncSportScoreTennis.
      if (e.source === "SportScore") continue;
      // Safe score merging happens in syncLiveTennis; an unmatched API-only row
      // must not overwrite either.
      if (e.source === "LiveTennisAPI" && old.source !== "LiveTennisAPI") continue;
      e.key = key;
      e.sportScoreId ??= old.sportScoreId;
      e.sportScoreSlug ??= old.sportScoreSlug;
      e.sportScoreUrl ??= old.sportScoreUrl;
      e.oddspapiFixtureId ??= old.oddspapiFixtureId;
      e.homeLogo ??= old.homeLogo;
      e.awayLogo ??= old.awayLogo;
      e.homeFlag ??= old.homeFlag;
      e.awayFlag ??= old.awayFlag;
      e.colors ??= old.colors;
      e.line ??= old.line;
      e.ranks ??= old.ranks;
      e.ltaId ??= old.ltaId;
      tennisFaces(e);
      // Состояние никогда не откатывается: устаревший «pre» не стирает лайв
      if (stateRank(e.state) < stateRank(old.state)) continue;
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
        e.awayFlag === old.awayFlag &&
        (e.source !== "LiveTennisAPI" && old.source !== "LiveTennisAPI" ||
          (e.source === old.source && Boolean(e.ref) === Boolean(old.ref)))
      )
        continue;
    } else {
      if (e.kind === "sport") bySig.set(dedupSig(e), e.key);
      if (e.state === "post" && !e.finishedAt) e.finishedAt = e.ts + sportDurationMs(e.cat);
    }
    S.events.set(e.key, e);
    S.dirty.add(e.key);
  }
  mergeEsports(esports);
  touch();
}

/**
 * LiveTennisAPI is a fallback, not a second model input. Match by both players
 * and keep the existing Flashscore key/enrichment whenever a safe alignment is
 * found. New API-only events intentionally have no Flashscore ref, so no
 * Flashscore H2H/odds/ranking request is made with a LiveTennisAPI id.
 */
async function syncLiveTennis(status: LiveTennisStatus): Promise<void> {
  if (!hasLiveTennisApi()) return;
  const matches = await fetchLiveTennisMatches(status);
  if (!matches.length) return;
  const events = [...S.events.values()].filter((e) => e.kind === "sport" && e.cat === "tennis");
  const used = new Set<string>();
  const additions: EvFull[] = [];
  const now = Date.now();
  let changed = false;

  for (const match of matches) {
    if (match.status !== status) continue;
    let best: { event: EvFull; alignment: NonNullable<ReturnType<typeof alignLiveTennisMatch>> } | null = null;
    let ambiguous = false;
    for (const event of events) {
      if (used.has(event.key) || event.state === "post" || event.state === "off") continue;
      const alignment = alignLiveTennisMatch(match, event);
      if (!alignment) continue;
      if (!best || alignment.score > best.alignment.score) {
        best = { event, alignment };
        ambiguous = false;
      } else if (alignment.score === best.alignment.score) ambiguous = true;
    }
    // Never guess between two similar players or two possible orientations.
    if (ambiguous) continue;
    if (best) {
      const id = Number(match.id);
      if (best.event.ltaId != null && best.event.ltaId !== id) continue;
      // Do not overwrite a newer state written by a concurrent refresh.
      if (S.events.get(best.event.key) !== best.event) continue;
      used.add(best.event.key);
      const identified = best.event.ltaId === id ? best.event : { ...best.event, ltaId: id };
      const next = applyLiveTennisMatch(identified, match, best.alignment) ?? identified;
      if (next !== best.event) {
        S.events.set(best.event.key, next);
        S.dirty.add(best.event.key);
        changed = true;
      }
      continue;
    }

    const event = liveTennisToEvent(match);
    if (!event) continue;
    // The unfiltered upcoming slate is only a fallback for the near calendar;
    // do not turn it into a multi-week archive dump.
    if (status === "upcoming" && (event.ts < now - 6 * HOUR || event.ts > now + 4 * DAY)) continue;
    additions.push(event);
    events.push(event);
    used.add(event.key);
  }

  if (additions.length) {
    merge(additions);
    changed = true;
  }
  if (changed) touch();
}

/** Reconcile only known LiveTennisAPI ids; never poll an archive by names. */
async function reconcileLiveTennis(onlyKey?: string): Promise<void> {
  if (!hasLiveTennisApi()) return;
  const now = Date.now();
  const candidates = [...S.events.values()]
    .filter((e) => {
      if (e.cat !== "tennis" || e.ltaId == null || (onlyKey != null && e.key !== onlyKey)) return false;
      if (e.state !== "in" && !(e.state === "pre" && now - e.ts > 15 * 60_000)) return false;
      // Explicit page checks use the detail-cache TTL as their minimum interval;
      // background passes are deliberately sparse to preserve the free daily
      // allowance for both discovery and result reconciliation.
      const interval = onlyKey != null ? 5 * 60_000 : 2 * HOUR;
      return now - (S.tried.get(`lta-result:${e.key}`) ?? 0) > interval;
    })
    .sort((a, b) =>
      (S.tried.get(`lta-result:${a.key}`) ?? 0) - (S.tried.get(`lta-result:${b.key}`) ?? 0) ||
      Number(b.state === "in") - Number(a.state === "in") || a.ts - b.ts,
    )
    .slice(0, onlyKey ? 1 : 2);
  let changed = false;
  let terminalChanged = false;
  // Detail reads are independent. Parallelize the small batch (the shared HTTP
  // throttle still spaces their starts) so three slow timeouts cannot turn a
  // 45-second serverless pass into a minute-long sequential poll.
  const found = await Promise.all(
    candidates.map(async (event) => {
      try {
        S.tried.set(`lta-result:${event.key}`, now);
        const match = await fetchLiveTennisMatch(event.ltaId!);
        if (!match) return null;
        const alignment = alignLiveTennisMatch(match, event);
        return alignment ? { event, match, alignment } : null;
      } catch {
        return null;
      }
    }),
  );
  for (const item of found) {
    if (!item) continue;
    const { event, match, alignment } = item;
    // A concurrent page refresh may already have merged a newer primary score
    // or terminal state. Never write this older snapshot over that update.
    if (S.events.get(event.key) !== event) continue;
    const finishedAt = now - event.ts < 5 * HOUR ? now : event.ts + sportDurationMs(event.cat);
    const next = applyLiveTennisResult(event, match, alignment, finishedAt);
    if (next) {
      S.events.set(event.key, next);
      S.dirty.add(event.key);
      changed = true;
      if (next.state === "post" || next.state === "off") terminalChanged = true;
    }
  }
  if (changed) {
    touch();
    // A newly confirmed final must settle an existing pending prediction now,
    // rather than leaving it pending until the next scheduled pass.
    if (terminalChanged) await settleAll();
  }
}

/**
 * SportScore is a fallback for missing events, not a second model input.
 * Primary events can receive only provider metadata; a SportScore-owned row also
 * reconciles its own state/score so cancelled and finished fixtures do not stay
 * frozen at "Not started". New rows are data-only discovery rows without a
 * Flashscore ref; the prediction pipeline explicitly excludes them.
 */
async function syncSportScoreTennis(dayOffsets: number[]): Promise<void> {
  const now = Date.now();
  const offsets = [...new Set(dayOffsets.length ? dayOffsets : [-1, 0, 1, 2])].slice(0, 4);
  const dates = offsets.map((offset) => new Date(now + offset * DAY).toISOString().slice(0, 10));
  const responses = await Promise.all(
    dates.map((date) =>
      fetchSportScoreFixtures("tennis", { date, limit: 200 }).catch((error) => {
        log(`SportScore tennis ${date}:`, String(error).slice(0, 140));
        return null;
      }),
    ),
  );
  const events = [...S.events.values()].filter((event) => event.kind === "sport" && event.cat === "tennis");
  const used = new Set<string>();
  const additionKeys = new Set<string>();
  const additions: EvFull[] = [];
  let changed = false;

  for (const response of responses) {
    if (!response) continue;
    for (const match of response.data) {
      const candidate = sportScoreMatchToEvent(match, now, "tennis");
      if (!candidate) continue;
      // Cancelled rows are not additions, but they must still be reconciled
      // with an existing SportScore-only event so a stale "Not started" row is
      // removed instead of being shown as a delayed/live match.
      if (candidate.state !== "off" && (candidate.ts < now - DAY || candidate.ts > now + 4 * DAY)) continue;
      let best: { event: EvFull; alignment: NonNullable<ReturnType<typeof alignSportScoreMatch>> } | null = null;
      let ambiguous = false;
      for (const event of events) {
        if (used.has(event.key) || event.state === "off") continue;
        const alignment = alignSportScoreMatch(match, event);
        if (!alignment) continue;
        if (!best || alignment.score > best.alignment.score) {
          best = { event, alignment };
          ambiguous = false;
        } else if (alignment.score === best.alignment.score) ambiguous = true;
      }
      if (best) {
        // Never guess between two similar players or two possible orientations.
        if (ambiguous) continue;
        used.add(best.event.key);
        if (S.events.get(best.event.key) !== best.event) continue;
        const next = applySportScoreMetadata(best.event, match, best.alignment);
        if (next) {
          tennisFaces(next);
          S.events.set(best.event.key, next);
          S.dirty.add(best.event.key);
          changed = true;
        }
        continue;
      }
      if (candidate.state === "off" || additionKeys.has(candidate.key) || S.events.has(candidate.key)) continue;
      additionKeys.add(candidate.key);
      additions.push(candidate);
    }
  }
  if (additions.length) merge(additions);
  if (changed || additions.length) touch();
}

/**
 * Add up to 50 additional football fixtures for tomorrow's MSK day. The
 * limit includes SportScore rows added by earlier refreshes, so repeated
 * passes are idempotent and never turn into an unbounded archive dump.
 * These are display-only fallback rows: the prediction pipeline intentionally
 * continues to exclude SportScore-only events.
 */
async function syncSportScoreFootballTomorrow(): Promise<void> {
  const now = Date.now();
  const targetDay = mskDay(now) + 1;
  const existing = [...S.events.values()].filter((event) => event.kind === "sport" && event.cat === "football");
  const remaining = remainingFootballExtraSlots(existing, targetDay);
  if (remaining <= 0) return;

  const dates = sportScoreDatesForMskDay(targetDay);
  const responses = await Promise.all(
    dates.map((date) =>
      fetchSportScoreFixtures("football", { date, limit: 200, status: "upcoming" }).catch((error) => {
        log(`SportScore football ${date}:`, String(error).slice(0, 140));
        return null;
      }),
    ),
  );
  const matches = responses.flatMap((response) => response?.data ?? []);
  const additions = selectSportScoreFootballAdditions(matches, existing, now, targetDay);
  if (additions.length) {
    merge(additions);
    touch();
  }
}

async function refreshDays(days: number[], syncSportScore = true) {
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
  if (days.includes(1)) await syncLiveTennis("upcoming").catch((e) => log("LiveTennisAPI upcoming:", String(e).slice(0, 160)));
  if (syncSportScore) {
    await syncSportScoreTennis(days).catch((e) => log("SportScore tennis:", String(e).slice(0, 160)));
    // The target is calculated from the current MSK day on every schedule
    // refresh, so the new tomorrow slate is added after midnight as well.
    await syncSportScoreFootballTomorrow().catch((e) => log("SportScore football tomorrow:", String(e).slice(0, 160)));
  }
  await settleAll();
}

export function refreshLive(): Promise<void> {
  return (S.liveJob ??= (async () => {
    const today = mskDay(Date.now());
    const tail = [...S.events.values()].some(
      (e) => e.kind === "sport" && mskDay(e.ts) === today - 1 && (e.state === "in" || (e.state === "pre" && e.ts > Date.now() - 6 * HOUR)),
    );
    await refreshDays(tail ? [0, -1] : [0], false);
    await syncLiveTennis("live").catch((e) => log("LiveTennisAPI live:", String(e).slice(0, 160)));
    await reconcileLiveTennis().catch((e) => log("LiveTennisAPI result check:", String(e).slice(0, 160)));
    await syncLiveTennis("upcoming").catch((e) => log("LiveTennisAPI upcoming:", String(e).slice(0, 160)));
    await syncSportScoreTennis(tail ? [0, -1] : [0]).catch((e) => log("SportScore tennis:", String(e).slice(0, 160)));
    await verifyEspnStates().catch((err) => log("проверка ESPN:", String(err).slice(0, 120)));
  })().finally(() => {
    S.liveJob = null;
  }));
}

/** Второй источник: ESPN scoreboard подтверждает финиш/старт матча для покрываемых
 *  лиг. Состояние только вперёд: pre → in → post. Счёт берём из ESPN. */
async function verifyEspnStates() {
  const bySlug = new Map<string, EvFull[]>();
  for (const e of S.events.values()) {
    if (e.kind !== "sport" || (e.state !== "pre" && e.state !== "in")) continue;
    const slug = espnSlugFor(e);
    if (slug) bySlug.set(slug, [...(bySlug.get(slug) ?? []), e]);
  }
  for (const [slug, events] of bySlug) {
    const states = await espnStates(slug).catch(() => null);
    if (!states?.size) continue;
    const match = (e: EvFull) => {
      const hn = norm(e.home);
      const an = norm(e.away);
      for (const [k, v] of states) {
        const [h, a] = k.split("|");
        if (Math.abs(v.date - e.ts) > 12 * 3_600_000) continue;
        if ((h === hn || h.includes(hn) || hn.includes(h)) && (a === an || a.includes(an) || an.includes(a))) return v;
      }
      return null;
    };
    for (const e of events) {
      const v = match(e);
      if (!v) continue;
      if (v.state === "in" && e.state === "pre") {
        e.state = "in";
        e.status = e.status || "Идёт";
        S.dirty.add(e.key);
      } else if (v.state === "post" && v.hs != null && v.as != null && e.state !== "post") {
        e.state = "post";
        e.hs = v.hs;
        e.as = v.as;
        e.status = "Завершён";
        e.finishedAt = Date.now() - e.ts < 5 * 3_600_000 ? Date.now() : e.ts + sportDurationMs(e.cat);
        S.dirty.add(e.key);
      }
    }
  }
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
        // OpenDota is a second source, not a reason to discard a fixture by
        // pair/day. The conservative identity pass below handles true dupes.
        list.push(...od);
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
  reconcileEsportsEvents();
  const all = [...S.events.values()].filter((e) => e.kind === "esport" && !S.esportsAliases.has(e.key));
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
          r: gameResult({ gf, ga }),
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
    const oddsChecks: SourceCheck[] = [];
    const moviOdds =
      e.state === "pre" && e.kind === "esport" && hasMovioddsApi()
        ? await check(oddsChecks, "MoviOdds · bet365", () => movioddsLookup(e), (o) => Boolean(sanitizeOdds(o)))
        : null;
    const oddspapi =
      hasOddsPapiApi() && e.kind === "esport" && (e.state === "pre" || e.state === "post")
        ? await check(oddsChecks, "OddsPapi", () => oddspapiLookup(e), (result) => Boolean(result?.odds))
        : null;
    if (oddspapi?.fixture.fixtureId && S.events.get(e.key) === e) e.oddspapiFixtureId = oddspapi.fixture.fixtureId;
    const oddspapiModelOdds = oddspapi && !oddspapi.historical ? oddspapi.odds : null;
    const modelOdds = sanitizeOdds(mergeOdds(moviOdds, oddspapiModelOdds));
    const homeGames = games(e, e.home);
    const awayGames = games(e, e.away);
    const h2hGames = games(e, e.home, e.away);
    const en: Enrich = {
      at: Date.now(),
      home: homeGames,
      away: awayGames,
      h2h: h2hGames,
      formChecks: [{ name: "Архив событий сайта", status: homeGames.length || awayGames.length || h2hGames.length ? "ok" : "empty" }],
      odds: sanitizeOdds(mergeOdds(moviOdds, oddspapi?.odds)),
      modelOdds,
      oddspapiOdds: sanitizeOdds(oddspapi?.odds),
      oddsChecks: oddsChecks.length ? oddsChecks : undefined,
      injuries: null,
      injurySource: { name: e.source, status: "no_data" },
      rating,
    };
    const line = en.odds?.books[0];
    if (line) e.line = { h: line.h, d: line.d, a: line.a, book: line.book };
    S.enrich.set(e.key, en);
    S.dirty.add(e.key);
    await applyPick(e, en);
  }
}

// ---------- Аналитика события ----------

/** Моменты до старта, когда пересчитываем матч: к ним выходят официальные составы и поздние отчёты о травмах. */
const CHECKPOINTS = [90, 60, 15];
const followsLineups = (e: EvFull) => (e.cat === "basketball" && (isNba(e) || isNcaa(e))) || (e.cat === "hockey" && e.prio >= 80) || (e.cat === "football" && e.prio >= 66);
/** Наступила контрольная точка, а данные ещё старше неё. */
const checkpointDue = (e: EvFull, at: number, now: number) =>
  CHECKPOINTS.some((m) => {
    const t = e.ts - m * 60_000;
    return now >= t && now < e.ts && at < t;
  });

/** Место в рейтинге ATP/WTA для каждого теннисного матча. */
async function ensureRanks(ev: EvFull): Promise<void> {
  if (ev.cat !== "tennis" || !ev.ref) return;
  const fresh = ev.ranks && (ev.state !== "pre" || Date.now() - ev.ranks.at < DAY);
  if (fresh) return;
  const r = await fetchPageRanks(ev);
  const cur = S.events.get(ev.key) ?? ev;
  cur.ranks = ev.ranks = r;
  tennisFaces(ev);
  tennisFaces(cur);
  S.dirty.add(ev.key);
}

async function rankWorker(deadline = Date.now() + 5 * 60_000) {
  const now = Date.now();
  const list = [...S.events.values()]
    .filter((e) => e.cat === "tennis" && e.ref && e.state !== "off" && !e.ranks && e.ts > now - 48 * HOUR && now - (S.tried.get(`r${e.key}`) ?? 0) > 30 * 60_000)
    .sort((a, b) => Math.abs(a.ts - now) - Math.abs(b.ts - now));
  let i = 0;
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (i < list.length && Date.now() < deadline) {
        const e = list[i++];
        S.tried.set(`r${e.key}`, Date.now());
        await ensureRanks(e).catch((err) => log(`рейтинг ${e.home}:`, String(err).slice(0, 80)));
      }
    }),
  );
  if (list.length) touch();
}

const filled = (r: { home: Injury[]; away: Injury[] }) => r.home.length + r.away.length > 0;

const streakOf = (gs: Game[]): number => {
  let k = 0;
  for (const g of gs) {
    const result = gameResult(g);
    if (result === "W") k++;
    else if (result === "L") { k = -1; break; }
    else break;
  }
  if (k >= 0) return k;
  // Первая игра проиграна: считаем серию поражений
  let l = 0;
  for (const g of gs) {
    if (gameResult(g) === "L") l++;
    else break;
  }
  return -l;
};

async function tableRowsFor(ev: EvFull): Promise<{ rows: TableRow[]; source: string } | null> {
  const ref = ev.ref;
  if (!ref) return null;
  const tk = `${ref.tour}_${ref.stage}`;
  const c = S.tables.get(tk);
  if (c && Date.now() - c.at < HOUR && c.rows.some((x) => x.id === ref.h) && c.rows.some((x) => x.id === ref.a))
    return { rows: c.rows, source: c.source ?? "Flashscore Standings" };
  const rows = await fetchTable(ev).catch(() => [] as TableRow[]);
  if (rows.length && rows.some((x) => x.id === ref.h) && rows.some((x) => x.id === ref.a)) {
    S.tables.set(tk, { at: Date.now(), rows, source: "Flashscore Standings" });
    return { rows, source: "Flashscore Standings" };
  }
  // Flashscore не дал обе команды (или таблицу вовсе) — запасной источник ESPN.
  const espn = await fetchStandingsEspn(ev).catch(() => null);
  if (espn?.length) {
    S.tables.set(tk, { at: Date.now(), rows: espn, source: "ESPN Standings" });
    return { rows: espn, source: "ESPN Standings" };
  }
  return rows.length ? { rows, source: "Flashscore Standings" } : null;
}

/**
 * Объединяет матчи двух источников: свои (Flashscore) оставляем как есть,
 * недостающие добавляем из второго источника. Deduplication выполняется до
 * slice, поэтому дубли не вытесняют старые уникальные матчи из формы/H2H.
 */
function mergeGames(primary: Game[], extra: Game[], limit = 10): Game[] {
  return mergeGameSources(primary, extra, limit);
}

function mergeApiMatches(base: Enrich["apiMatches"], extra: FormAndH2H): NonNullable<Enrich["apiMatches"]> {
  const merge = (oldItems: unknown[] | undefined, next: ApiMatch[]) => {
    const byId = new Map<number, unknown>();
    for (const item of [...(oldItems ?? []), ...next]) {
      const id = (item as ApiMatch | null)?.id;
      if (typeof id === "number") byId.set(id, item);
    }
    return [...byId.values()].slice(-40);
  };
  return { home: merge(base?.home, extra.homeMatches), away: merge(base?.away, extra.awayMatches) };
}

function footballFormRetryDue(ev: EvFull, en: Enrich): boolean {
  return Boolean(
    hasFootballApi() &&
      ev.kind === "sport" &&
      ev.cat === "football" &&
      ev.prio >= 66 &&
      ev.ref &&
      ev.state === "pre" &&
      ev.ts > Date.now() &&
      (!en.h2h.length || !en.apiMatches) &&
      Date.now() - (S.tried.get(`football-form:${ev.key}`) ?? 0) > 6 * HOUR,
  );
}

/** Лениво дозагружаем только отсутствующие данные у ещё не начавшегося матча. */
async function retryFootballForm(ev: EvFull, en: Enrich): Promise<Enrich> {
  if (!footballFormRetryDue(ev, en)) return en;
  S.tried.set(`football-form:${ev.key}`, Date.now());
  const name = "5DollarFootballAPI · форма и личные встречи";
  const checks: SourceCheck[] = [];
  const extra = await check(checks, name, () => formAndH2H(ev), (r) => r.found || r.h2h.length > 0);
  const formChecks = [...(en.formChecks ?? []).filter((c) => c.name !== name), ...checks];
  if (!extra) {
    // Даже пустой ответ полезно показать в карточке, но прогноз при этом не меняем.
    const next: Enrich = { ...en, at: Date.now(), formChecks };
    S.enrich.set(ev.key, next);
    S.dirty.add(ev.key);
    touch();
    return next;
  }
  const next: Enrich = {
    ...en,
    at: Date.now(),
    home: mergeGames(en.home, extra.home),
    away: mergeGames(en.away, extra.away),
    h2h: mergeGames(en.h2h, extra.h2h, 20),
    apiMatches: mergeApiMatches(en.apiMatches, extra),
    formChecks,
  };
  S.enrich.set(ev.key, next);
  S.dirty.add(ev.key);
  // applyPick сам не трогает начавшиеся/завершённые матчи и ручной прогноз.
  await applyPick(ev, next, en).catch((e) => log("дозагрузка прогноза:", String(e).slice(0, 120)));
  touch();
  return next;
}

const SPORTSCORE_ODDS_CHECK = "SportScore · котировки";

function sportScoreOddsCheck(en?: Enrich | null): SourceCheck | undefined {
  return en?.oddsChecks?.find((item) => item.name.startsWith(SPORTSCORE_ODDS_CHECK));
}

/**
 * Existing cards need an explicit enrichment/detail refresh after deployment.
 * The timestamp is separate from the normal prediction queue so an odds-only
 * refresh never has to recalculate a published pick.
 */
function sportScoreOddsRefreshDue(ev: EvFull, en?: Enrich | null, now = Date.now()): boolean {
  if (!sportScoreEventSport(ev) || ev.state === "off" || !hasSportScoreFallbackContext(ev)) return false;
  if (!en) return true;
  const last = S.tried.get(`ss-odds:${ev.key}`) ?? 0;
  // Migrate old combined cache rows once; they do not have a separate
  // SportScore odds object yet. Respect the same cooldown after a failed
  // migration so a broken provider cannot cause a reload loop.
  if (sportScoreOddsCheck(en)?.status === "ok" && !en.sportScoreOdds) {
    return !last || now - last >= 30 * 60_000;
  }
  if (!last) return true;
  const soon = ev.state === "pre" && ev.ts - now < 90 * 60_000;
  return now - last >= (soon ? 30 * 60_000 : 6 * HOUR);
}

/** SportScore-only rows need their own terminal-state reconciliation even when
 * their odds/form cache is fresh. The cooldown prevents a detail reload loop. */
function sportScoreStateRefreshDue(ev: EvFull, now = Date.now()): boolean {
  if (ev.cat !== "tennis" || ev.source !== "SportScore" || (ev.state !== "pre" && ev.state !== "in")) return false;
  if (ev.state === "pre" && now < ev.ts + 15 * 60_000) return false;
  const last = S.tried.get(`ss-state:${ev.key}`) ?? 0;
  return !last || now - last >= (ev.state === "in" ? 5 * 60_000 : 30 * 60_000);
}

async function buildEnrich(ev: EvFull): Promise<Enrich> {
  const post = ev.state === "post";
  const cachedEnrich = S.enrich.get(ev.key) ?? null;
  const team = ev.cat === "football" || ev.cat === "hockey" || ev.cat === "basketball";
  const checks: SourceCheck[] = [];
  const formChecks: SourceCheck[] = [];
  const oddsChecks: SourceCheck[] = [];
  const hasLine = (o?: Odds | null) => Boolean(o && sanitizeOdds(o));

  // LiveTennisAPI-only события не имеют Flashscore ref. Не отправляем их id
  // в Flashscore, но отдельно пробуем реальную предматчевую линию MoviOdds.
  const hasFsRef = Boolean(ev.ref);
  const emptyGames = { home: [] as Game[], away: [] as Game[], h2h: [] as Game[] };
  const [games, primaryOdds, fsOdds, moviOdds, oddspapi, inj, espnRanks] = await Promise.all([
    hasFsRef
      ? check(formChecks, "Flashscore · форма и H2H", () => fetchH2H(ev), (r) => Boolean(r.home.length || r.away.length || r.h2h.length)).then((r) => r ?? emptyGames)
      : Promise.resolve(emptyGames),
    !post && hasFsRef && process.env.ODDS_API_KEY ? check(oddsChecks, "The Odds API", () => theOddsApiLookup(ev), hasLine) : Promise.resolve(null),
    hasFsRef ? check(oddsChecks, "Flashscore · линии букмекеров", () => fetchOdds(ev, post), hasLine) : Promise.resolve(null),
    !post && ev.cat === "tennis" && hasMovioddsApi()
      ? check(oddsChecks, "MoviOdds · bet365", () => movioddsLookup(ev), hasLine)
      : Promise.resolve(null),
    ev.kind === "esport" && hasOddsPapiApi() && (ev.state === "pre" || ev.state === "post")
      ? check(oddsChecks, "OddsPapi", () => oddspapiLookup(ev), (result) => Boolean(result?.odds))
      : Promise.resolve(null),
    team && hasFsRef && ev.prio >= 55 ? check(checks, "Flashscore", () => fetchInjuries(ev), filled) : Promise.resolve(null),
    ev.cat === "tennis" && hasFsRef ? fetchTennisRanks(ev).catch(() => null) : Promise.resolve(null),
    ev.cat === "tennis" && hasFsRef ? ensureRanks(ev).catch(() => null) : Promise.resolve(null),
  ]);
  if (oddspapi?.fixture.fixtureId && S.events.get(ev.key) === ev) ev.oddspapiFixtureId = oddspapi.fixture.fixtureId;

  const archived = archiveEventForm([...S.events.values()], ev);
  if (archived.found) {
    games.home = mergeGames(games.home, archived.home);
    games.away = mergeGames(games.away, archived.away);
    games.h2h = mergeGames(games.h2h, archived.h2h, 20);
  }
  // This marker also lets loadDetail refresh pre-multi-source cached enrichments
  // once, without changing an already published prediction.
  formChecks.push({ name: "Архив событий сайта", status: archived.found ? "ok" : "empty" });

  // Второй источник формы и личных встреч: 5DollarFootballAPI. Не заменяет Flashscore,
  // а дополняет его — берём объединение, поэтому данных становится больше, а не меньше.
  // Он идёт до SportScore, чтобы не тратить fallback quota и не менять prediction rules
  // там, где основной football source уже дал данные.
  let extraForm: FormAndH2H | null = null;
  if (ev.cat === "football" && ev.prio >= 66 && ev.ref && hasFootballApi()) {
    extraForm = await check(formChecks, "5DollarFootballAPI · форма и личные встречи", () => formAndH2H(ev), (r) => r.found);
    if (extraForm?.found) {
      games.home = mergeGames(games.home, extraForm.home);
      games.away = mergeGames(games.away, extraForm.away);
      games.h2h = mergeGames(games.h2h, extraForm.h2h, 20);
    }
  }

  const sportScoreSupported = sportScoreEventSport(ev);
  const sportScoreContext = hasSportScoreFallbackContext(ev);
  const formMissing = !games.home.length || !games.away.length || !games.h2h.length;
  // Fallback-only tennis events (LiveTennisAPI or a slug-only SportScore row)
  // have no Flashscore ref, but remain eligible for a bounded aligned search.
  const sportScoreFormRequested =
    Boolean(sportScoreSupported) && sportScoreContext && (ev.state === "pre" || ev.state === "in") && formMissing;
  // SportScore is attempted for every supported sport, not just tennis or
  // events with a missing primary line. The adapter still requires an exact
  // participant/time alignment before any bookmaker row is accepted.
  const sportScoreOddsRequested = Boolean(sportScoreSupported) && sportScoreOddsRefreshDue(ev, cachedEnrich);
  const sportScoreStateRequested = sportScoreStateRefreshDue(ev);
  const needsSportScore = sportScoreFormRequested || sportScoreOddsRequested || sportScoreStateRequested;
  if (sportScoreOddsRequested) S.tried.set(`ss-odds:${ev.key}`, Date.now());
  if (sportScoreStateRequested) S.tried.set(`ss-state:${ev.key}`, Date.now());
  const previousSportScoreOddsCheck = sportScoreOddsCheck(cachedEnrich);
  let sportScoreFallback: Awaited<ReturnType<typeof fetchCombinedSportScoreFallback>> = null;
  if (needsSportScore) {
    const sportScoreRequestChecks: SourceCheck[] = [];
    const sportLabel = CAT_RU[ev.cat] ?? ev.cat;
    sportScoreFallback = await check(
      sportScoreRequestChecks,
      `SportScore · ${sportLabel}`,
      () =>
        fetchCombinedSportScoreFallback(ev, {
          homeForm: sportScoreFormRequested && !games.home.length,
          awayForm: sportScoreFormRequested && !games.away.length,
          h2h: sportScoreFormRequested && !games.h2h.length,
          // Odds normally live only in match detail. Form-only lookups can use
          // the fixture row; an odds lookup always asks for the detail.
          detail: Boolean(ev.sportScoreId || ev.sportScoreSlug) || sportScoreOddsRequested || sportScoreStateRequested,
        }),
      (result) => shouldKeepSportScoreFallback(result, sportScoreStateRequested),
    );
    const requestStatus = sportScoreRequestChecks[0]?.status ?? "empty";
    const datasetStatus = (found: boolean): SourceCheck["status"] => (requestStatus === "ok" ? (found ? "ok" : "empty") : requestStatus);
    if (sportScoreFormRequested) {
      formChecks.push(
        { name: `SportScore · H2H · ${sportLabel}`, status: datasetStatus(Boolean(sportScoreFallback?.h2h.length)) },
        { name: `SportScore · форма · ${sportLabel}`, status: datasetStatus(Boolean(sportScoreFallback?.home.length || sportScoreFallback?.away.length)) },
      );
    }
    if (sportScoreOddsRequested || sportScoreFallback?.odds) {
      oddsChecks.push({
        name: `SportScore · котировки · ${sportLabel}`,
        status: sportScoreFallback?.odds ? "ok" : requestStatus === "ok" ? "empty" : requestStatus,
      });
    } else if (previousSportScoreOddsCheck) {
      oddsChecks.push(previousSportScoreOddsCheck);
    }
    if (sportScoreFallback) {
      games.home = mergeGames(games.home, sportScoreFallback.home);
      games.away = mergeGames(games.away, sportScoreFallback.away);
      games.h2h = mergeGames(games.h2h, sportScoreFallback.h2h, 20);
      const metadata = applyCombinedSportScoreMetadata(
        ev,
        sportScoreFallback.match,
        sportScoreFallback.alignment,
      );
      if (metadata && S.events.get(ev.key) === ev) {
        // Never mutate a concurrently refreshed event in place.
        S.events.set(ev.key, metadata);
        S.dirty.add(ev.key);
        touch();
      }
    }
  }

  // Обе забьют от Bet365: один запрос на матч. Дальше модель сама решает,
  // ставить ли ОЗ в прогноз — пороги, калибровка и расчёт результата у неё уже есть.
  let extraBtts: Odds["btts"] = [];
  if (ev.cat === "football" && ev.prio >= 66 && ev.ref && hasFootballApi()) {
    const bo = await check(oddsChecks, "5DollarFootballAPI · обе забьют", () => fetchBookOdds(ev), (r) => Boolean(r?.btts));
    if (bo?.btts) extraBtts = [{ book: "Bet 365", prio: 2, yes: bo.btts.yes, no: bo.btts.no, openYes: bo.btts.openYes, openNo: bo.btts.openNo }];
  }

  // Для тенниса не отбрасываем Flashscore, когда ответил другой агрегатор:
  // разные конторы нужны для сравнения no-vig и edge. Hockey и остальные виды
  // сохраняют прежний priority/fallback, чтобы не менять старые правила.
  const oddspapiModelOdds = oddspapi && !oddspapi.historical ? oddspapi.odds : null;
  const baseOdds =
    ev.kind === "esport"
      ? mergeOdds(moviOdds, oddspapiModelOdds)
      : ev.cat === "tennis"
        ? mergeOdds(primaryOdds, fsOdds, moviOdds)
        : (primaryOdds ?? fsOdds);
  // Keep the SportScore-only rows for the next cache refresh. If this pass
  // actually retried the provider, do not resurrect a stale failed line.
  const sportScoreOdds = sanitizeOdds(
    sportScoreFallback?.odds ?? (sportScoreOddsRequested ? null : cachedEnrich?.sportScoreOdds),
  );
  let modelOdds = sanitizeOdds(baseOdds);
  if (extraBtts.length && modelOdds) {
    const list = (modelOdds.btts ??= []);
    for (const b of extraBtts) if (!list.some((x) => /bet ?365/i.test(x.book))) list.push(b);
  } else if (extraBtts.length && !modelOdds) {
    modelOdds = sanitizeOdds({ books: [], ot: [], dc: [], btts: extraBtts, totals: [], hcps: [] });
  }
  if (!modelOdds && !post && espnSlugFor(ev)) {
    modelOdds = sanitizeOdds(await check(oddsChecks, "ESPN · DraftKings", () => espnOddsFallback(ev), hasLine));
  }
  if (modelOdds && !modelOdds.source) {
    modelOdds.source = { name: "Flashscore Odds", status: "ok" };
  }
  // The UI gets all real bookmaker rows, while modelOdds deliberately excludes
  // the SportScore supplement. mergeOdds deduplicates equal book/market rows.
  const odds = sanitizeOdds(mergeOdds(modelOdds, sportScoreOdds, oddspapi?.odds));

  let injuries = inj;
  let name = "Flashscore";
  let impact: Enrich["impact"] = null;
  let injuryChecks = checks;
  if (ev.cat === "basketball" && ev.state === "pre") {
    const news = await basketNews(ev, { home: games.home, away: games.away, odds: modelOdds }, inj, checks, S.enrich.get(ev.key)?.impact).catch((e) => {
      log(`травмы ${ev.home}:`, String(e).slice(0, 120));
      return null;
    });
    if (news) {
      ({ injuries, impact, source: name } = news);
      injuryChecks = news.impact.checks;
    }
  }
  if (!injuries && isNhl(ev)) {
    const fb = await check(checks, "DailyFaceoff / ESPN", () => espnInjuries(ev), (r) => filled(r.data));
    if (fb) [injuries, name] = [fb.data, fb.source.name];
  }

  const [r, one] = [ev.ranks, (x?: (number | null)[]) => (x?.length && x.every((v) => v) ? Math.round(x.reduce<number>((t, v) => t + v!, 0) / x.length) : null)];
  let standing: Enrich["standing"] = null;
  const ref = ev.ref;
  if (ref && ev.cat !== "tennis") {
    const t = await tableRowsFor(ev).catch(() => null);
    const rows = t?.rows;
    if (rows) {
      const hr = rows.find((x) => x.id === ref.h);
      const ar = rows.find((x) => x.id === ref.a);
      if (hr && ar)
        standing = {
          hPos: hr.pos,
          aPos: ar.pos,
          hWinPct: hr.played ? hr.w / hr.played : 0.5,
          aWinPct: ar.played ? ar.w / ar.played : 0.5,
          hPpg: hr.played ? hr.pts / hr.played : null,
          aPpg: ar.played ? ar.pts / ar.played : null,
          hStreak: streakOf(games.home),
          aStreak: streakOf(games.away),
        };
    }
  }
  return {
    at: Date.now(),
    ...games,
    apiMatches: extraForm?.found ? { home: extraForm.homeMatches.slice(0, 20), away: extraForm.awayMatches.slice(0, 20) } : null,
    standing,
    odds,
    modelOdds,
    sportScoreOdds,
    oddspapiOdds: sanitizeOdds(oddspapi?.odds),
    oddsChecks,
    injuries,
    injurySource: { name, status: injuries && filled(injuries) ? "ok" : "no_data" },
    injuryChecks,
    formChecks,
    impact,
    tennisRanks:
      ev.cat === "tennis"
        ? {
            hRank: one(r?.h) ?? espnRanks?.hRank ?? null,
            hPts: espnRanks?.hPts ?? null,
            aRank: one(r?.a) ?? espnRanks?.aRank ?? null,
            aPts: espnRanks?.aPts ?? null,
            source: r
              ? `Рейтинг ${r.tour || "ATP/WTA"} · Flashscore`
              : (espnRanks?.source ?? (sportScoreFormRequested && sportScoreFallback ? "SportScore · форма/H2H, без рейтинга" : "ATP / WTA")),
          }
        : null,
  };
}

function nextTarget(workerIdx: number): EvFull | null {
  const now = Date.now();
  const today = mskDay(now);
  //Та же выборка, что попадает в снапшот: лишние upcoming B.League не
  // тратят Requests на enriched-данные и не создают новые прогнозы.
  const visible = new Set(limitUpcomingBLeague([...S.events.values()], now).map((e) => e.key));
  const sportPredCount: Record<string, number> = {};
  for (const p of S.preds.values()) {
    if (p.kind === "sport" && !p.retro) {
      const event = S.events.get(p.eventKey);
      if (event && !visible.has(event.key)) continue;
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
    const canWithoutFsRef =
      e.kind === "sport" && e.cat === "tennis" && e.state === "pre" && (hasMovioddsApi() || Boolean(e.sportScoreId || e.sportScoreSlug));
    if (e.kind !== "sport" || (!e.ref && !canWithoutFsRef)) continue;
    if (!visible.has(e.key)) continue;
    if (S.tried.has(`lock:${e.key}`) || S.tried.has(`ss-lock:${e.key}`)) continue;
    const en = S.enrich.get(e.key);
    const tried = S.tried.get(e.key) ?? 0;
    // К контрольным точкам перед стартом пересчитываем вне очереди
    const due = Boolean(en) && e.state === "pre" && followsLineups(e) && checkpointDue(e, Math.max(en!.at, tried), now);
    if (!due && now - tried < 20 * 60_000) continue;

    const d = mskDay(e.ts) - today;
    let score = -1;
    if (e.state === "pre" && e.ts > now && e.ts < now + 2 * DAY + 12 * HOUR) {
      const soon = e.ts - now < 90 * 60_000;
      const news = e.cat === "basketball" && isNba(e) && e.ts - now < 12 * HOUR;
      const stale = due || !en || now - en.at > (soon || news ? 35 * 60_000 : 3 * HOUR);
      if (stale) {
        const catHave = sportPredCount[`${d === 0 ? 0 : 1}:${e.cat}`] ?? 0;
        const quotaBoost = catHave < 18 ? 280 - catHave * 12 : 0;
        const dayBoost = d === 0 ? 180 : d === 1 ? 160 : 60;
        score = 1000 + e.prio + quotaBoost + dayBoost + (soon ? 260 : 0) + (due ? 400 : 0) + (en ? 0 : 220) + ((idx + workerIdx) % 7);
      }
    } else if (e.state === "post" && !isSportScoreOnly(e) && !S.preds.has(e.key) && !en && e.ts > now - 40 * HOUR && e.prio >= 45) {
      score = 400 + e.prio;
    }
    if (score > top) [best, top] = [e, score];
  }
  if (best) S.tried.set(`lock:${best.key}`, now);
  return top >= 0 ? best : null;
}

/** Low-priority queue for display-only SportScore bookmaker rows. */
function nextSportScoreOddsTarget(workerIdx = 0): EvFull | null {
  const now = Date.now();
  let best: EvFull | null = null;
  let top = -Infinity;
  let idx = 0;
  for (const e of S.events.values()) {
    idx++;
    if (e.kind !== "sport" || !sportScoreEventSport(e) || e.state === "off") continue;
    if (S.tried.has(`ss-lock:${e.key}`) || S.tried.has(`lock:${e.key}`) || S.detailJobs.has(e.key)) continue;
    const en = S.enrich.get(e.key);
    if (!sportScoreOddsRefreshDue(e, en, now)) continue;
    const last = S.tried.get(`ss-odds:${e.key}`) ?? 0;
    // A failed/migrated request must not be selected again by the other
    // workers in the same pass. The provider cache has its own failure TTL.
    if (last && now - last < 30 * 60_000) continue;
    const modelInput = en?.modelOdds === undefined ? en?.odds : en?.modelOdds;
    const soon = e.state === "pre" && e.ts - now < 90 * 60_000;
    const statePriority = e.state === "pre" ? 300 : e.state === "in" ? 250 : e.ts > now - 40 * HOUR ? 80 : -150;
    const score =
      statePriority +
      (en ? 0 : 400) +
      (!hasOddsLines(modelInput) ? 180 : 0) +
      (e.sportScoreId || e.sportScoreSlug ? 80 : 0) +
      (soon ? 120 : 0) +
      (e.prio ?? 50) / 100 +
      ((idx + workerIdx) % 5) / 10;
    if (score > top) {
      best = e;
      top = score;
    }
  }
  if (best) S.tried.set(`ss-lock:${best.key}`, now);
  return best;
}

/**
 * Refresh enrichment/detail without calling applyPick for an existing card.
 * This is deliberately separate from the normal prediction queue.
 */
async function analyseSportScoreOddsNext(workerIdx = 0, deadline = Infinity): Promise<number> {
  if (Date.now() > deadline) return 0;
  const ev = nextSportScoreOddsTarget(workerIdx);
  if (!ev) return 0;
  const hadEnrichment = Boolean(S.enrich.get(ev.key));
  try {
    const en = await buildEnrich(ev);
    const currentEvent = S.events.get(ev.key) ?? ev;
    S.enrich.set(ev.key, en);
    const detail = S.detail.get(ev.key);
    if (detail) S.detail.set(ev.key, { ...detail, enrich: en, at: Math.max(detail.at, Date.now()) });
    S.dirty.add(ev.key);
    // A newly discovered event follows the normal initial prediction path.
    // Existing cards are display-only refreshes and keep their saved pick.
    if (!hadEnrichment && !S.preds.has(ev.key)) await applyPick(currentEvent, en);
    touch();
  } catch (e) {
    S.tried.set(`ss-odds:${ev.key}`, Date.now());
    log(`SportScore котировки ${ev.home} — ${ev.away}:`, String(e).slice(0, 140));
    await sleep(250);
  } finally {
    S.tried.delete(`ss-lock:${ev.key}`);
  }
  return 1;
}

/** Возвращает число обработанных матчей: 0 означает, что очередь пуста. */
async function analyseNext(workerIdx = 0, deadline = Infinity): Promise<number> {
  let done = 0;
  for (let batch = 0; batch < 20; batch++) {
    if (Date.now() > deadline) break;
    const ev = nextTarget(workerIdx);
    if (!ev) break;
    done++;
    S.tried.set(ev.key, Date.now());
    try {
      const en = await buildEnrich(ev);
      const prevEn = S.enrich.get(ev.key);
      S.enrich.set(ev.key, en);
      const cur = S.events.get(ev.key) ?? ev;
      const b = en.odds?.books[0] ?? (en.odds?.ot[0] ? { ...en.odds.ot[0], d: null } : null);
      if (b && !isSportScoreOnly(cur) && !usesSportScoreEnrich(en)) cur.line = { h: b.h, d: b.d, a: b.a, book: b.book };
      S.dirty.add(ev.key);
      await applyPick(cur, en, prevEn);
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
    const t = limitUpcomingBLeague([...S.events.values()], now)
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
  if (workerIdx === 0 && Date.now() < deadline) {
    const oddsDone = await analyseSportScoreOddsNext(0, deadline);
    if (oddsDone) done++;
  }
  return done;
}

/** Прогноз изменился из-за состава: прежний не стираем, а показываем как архивный. */
function keepSuperseded(old: Pick, next: Pick, same: boolean, prevEn?: Enrich | null, en?: Enrich | null) {
  next.superseded = old.superseded;
  if (old.newsSig == null || next.newsSig == null || old.newsSig === next.newsSig) return;
  if (same && Math.abs(old.p - next.p) < 0.03) return;
  const [was, now] = [old.newsSig, next.newsSig].map((x) => x.split("|").filter(Boolean));
  const RU: Record<string, string> = { Out: "не сыграет", Doubtful: "вряд ли сыграет", Questionable: "под вопросом", Probable: "скорее сыграет" };
  const say = (x: string) => `${x.slice(0, x.lastIndexOf(":"))}: ${RU[x.slice(x.lastIndexOf(":") + 1)] ?? "статус изменился"}`;
  const fresh = now.filter((x) => !was.includes(x)).map(say);
  const back = was.filter((x) => !now.some((y) => y.startsWith(x.slice(0, x.lastIndexOf(":") + 1)))).map((x) => `${x.slice(0, x.lastIndexOf(":"))}: снова в строю`);

  // Структурированные изменения только по звёздам (impact.tier === 1): для чипов
  // с фото и эмблемой клуба. Свежие потери берём из новой аналитики, вернувшихся — из предыдущей.
  const findInj = (list: Enrich["injuries"] | undefined, name: string) => {
    if (!list) return null;
    for (const [side, arr] of [["h", list.home], ["a", list.away]] as const) {
      const inj = arr.find((i) => i.name === name || i.name.toLowerCase() === name.toLowerCase());
      if (inj) return { inj, side };
    }
    return null;
  };
  const nameOf = (x: string) => x.slice(0, x.lastIndexOf(":"));
  const changes: PlayerChange[] = [];
  for (const x of now.filter((y) => !was.includes(y))) {
    const found = findInj(en?.injuries, nameOf(x));
    if (found?.inj.impact?.tier === 1)
      changes.push({ name: found.inj.name, side: found.side, status: found.inj.status === "Out" ? "out" : "unsure", photo: found.inj.photo });
  }
  for (const x of was.filter((y) => !now.some((z) => z.startsWith(nameOf(y) + ":")))) {
    const found = findInj(prevEn?.injuries, nameOf(x));
    if (found?.inj.impact?.tier === 1) changes.push({ name: found.inj.name, side: found.side, status: "back", photo: found.inj.photo });
  }

  next.superseded = [
    {
      label: old.label,
      p: old.p,
      odds: old.odds,
      at: old.fixedAt ?? Date.now(),
      reason: [...fresh, ...back].slice(0, 4).join("; ") || "изменился состав",
      ...(changes.length ? { changes } : {}),
    },
    ...(old.superseded ?? []),
  ].slice(0, 3);
}

async function applyPick(ev: EvFull, en: Enrich, prevEn?: Enrich | null, allowDrop = false) {
  // SportScore-only rows and enrichments that actually used SportScore never
  // create/recalculate a financial prediction. Primary-only enrichments keep
  // their normal behavior.
  if (isSportScoreOnly(ev) || usesSportScoreEnrich(en)) return;
  if (!bLeaguePredictionAllowed(ev)) {
    if (allowDrop) await dropPendingPrediction(ev);
    return;
  }
  const now = Date.now();
  const old = S.preds.get(ev.key);
  const pre = ev.state === "pre" && ev.ts > now;
  if (!pre && (ev.state !== "post" || old)) return;
  if (old && old.status !== "pending") return;
  // Прогноз, назначенный вручную, модель не пересчитывает: его выбрал владелец.
  if (old?.pick?.why?.startsWith("Главный прогноз назначен вручную")) return;

  const pick = predict(ev, en, S.model);
  if (!pick) {
    // При пересчёте по новым правилам отсечённый прогноз убираем, а не
    // оставляем старый «перетянутый» до старта матча.
    if (allowDrop && old && old.status === "pending") await dropPendingPrediction(ev);
    return;
  }
  if (old?.pick?.openOdds && !pick.openOdds) pick.openOdds = old.pick.openOdds;
  if (!pick.openOdds && pick.odds) pick.openOdds = pick.odds;
  const same = old && old.pick.market === pick.market && old.pick.sel === pick.sel && old.pick.line === pick.line && (old.pick.unit ?? null) === (pick.unit ?? null);
  pick.newsSig = en.impact?.sig;
  if (old) keepSuperseded(old.pick, pick, Boolean(same), prevEn, en);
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
    try {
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
    } catch {
      // Прогноз нужен на экране даже без БД — сохраняем локально
    }
  }
  S.preds.set(ev.key, row);
}

// ---------- Экспрессы дня ----------

const finishedAt = (r: Row) => S.events.get(r.eventKey)?.finishedAt ?? +r.commence + sportDurationMs(r.cat as Cat);
const settledRows = () => canonicalPredictionRows().filter((r) => (r.status === "won" || r.status === "lost") && rowPredictionAllowed(r));
const expressFactors = () => pickFactors(settledRows().map((r) => ({ cat: r.cat, market: r.market, p: r.probability, won: r.status === "won" })));

async function saveExpress(x: Express, create: boolean) {
  if (hasDb) {
    try {
      const row = { payload: x, status: x.status, updatedAt: new Date() };
      if (create) {
        const got = await db.insert(expresses).values({ id: x.id, day: x.day, createdAt: new Date(x.createdAt), ...row }).onConflictDoNothing().returning({ id: expresses.id });
        // Такой номер уже занял другой экземпляр функции: берём его вариант
        if (!got.length) {
          const [o] = await db.select().from(expresses).where(eq(expresses.id, x.id)).limit(1);
          if (o) S.express.set(o.id, o.payload as Express);
          return;
        }
      } else await db.update(expresses).set(row).where(eq(expresses.id, x.id));
    } catch {
      // Экспрессы работают и в памяти
    }
  }
  S.express.set(x.id, x);
}

const canonicalExpressKey = (key: string): string => S.esportsAliases.get(key) ?? key;

function expressEvents(now: number, includeInternal = false): ExpressEvent[] {
  reconcileEsportsEvents();
  const visibleEvents = [...S.events.values()].filter((event) => event.kind !== "esport" || !S.esportsAliases.has(event.key));
  const visible = new Set(limitUpcomingBLeague(visibleEvents, now).map((e) => e.key));
  const events = canonicalPredictionRows().flatMap((r) => {
    const ev = S.events.get(r.eventKey);
    return ev && !r.retro && visible.has(ev.key) ? [{ ev, pick: r.pick, status: r.status as PickStatus }] : [];
  });
  return includeInternal ? expandExpressEvents(events) : events;
}

/** Рассчитывает экспрессы по завершённым матчам и следит, чтобы открытых всегда было не меньше пяти. */
export async function manageExpresses(debug = false) {
  reconcileEsportsEvents();
  const now = Date.now();
  const find = (key: string) => {
    const canonicalKey = S.esportsAliases.get(key) ?? key;
    const row = S.preds.get(canonicalKey) ?? S.preds.get(key);
    return {
      ev: S.events.get(canonicalKey) ?? S.events.get(key),
      pick: row?.pick,
      status: row?.status as PickStatus | undefined,
      scoreHome: row?.scoreHome,
      scoreAway: row?.scoreAway,
      commence: row?.commence,
    };
  };
  let changed = false;
  // Расчёт — не показ upcoming-списка: даже карточка с сейчас скрытой ногой
  // должна быть досчитана и сохранена. Новую генерацию фильтруем отдельно ниже.
  for (const x of [...S.express.values()]) {
    const next = settleExpress(x, find, now) ?? finishLegs(x, find, now);
    if (!next) continue;
    await saveExpress(next, false);
    changed = true;
  }
  // Сначала резервируем ноги для следующего дня, чтобы обычная генерация
  // текущего дня не заняла их раньше вечернего набора из пяти карточек.
  await generateDailyExpresses(false, now, false).catch((e) => log("ежедневные экспрессы:", String(e).slice(0, 200)));
  // Вечерняя генерация super происходит в том же существующем cron-цикле;
  // новый отдельный планировщик не нужен.
  await generateDailySuperExpresses(false, now, false).catch((e) => log("супер-экспрессы:", String(e).slice(0, 200)));
  const day = mskDay(now);
  const events = expressEvents(now, true);
  const dayEnd = (day + 1) * DAY - 3 * HOUR;
  const factors = expressFactors();
  const generated = buildExpresses(activeExpresses(now), events, now, day, dayEnd, factors, undefined, {
    canonicalKey: canonicalExpressKey,
    includeInternalHighConfidence: true,
  });
  for (const x of generated) {
    await saveExpress(x, true);
    changed = true;
  }
  if (changed) touch();
  if (debug) {
    return {
      stored: [...S.express.values()].map((x) => ({ id: x.id, day: x.day, status: x.status })),
      events: events.length,
      factors,
      candidates: [dayEnd, dayEnd + 24 * HOUR, dayEnd + 48 * HOUR].map((horizon) =>
        expressCandidateSummary(events, now, horizon, factors),
      ),
      tomorrowCandidates: (() => {
        const tomorrowEnd = (day + 2) * DAY - 3 * HOUR;
        return [tomorrowEnd, tomorrowEnd + 24 * HOUR, tomorrowEnd + 48 * HOUR].map((horizon) =>
          expressCandidateSummary(events, now, horizon, factors),
        );
      })(),
      tomorrowUnadjustedCandidates: (() => {
        const tomorrowEnd = (day + 2) * DAY - 3 * HOUR;
        return [tomorrowEnd, tomorrowEnd + 24 * HOUR, tomorrowEnd + 48 * HOUR].map((horizon) =>
          expressCandidateSummary(events, now, horizon, []),
        );
      })(),
      generated: generated.map((x) => ({ id: x.id, p: x.p, legs: x.legs.map((l) => l.key) })),
    };
  }
}

// Разовая замена по явному запросу владельца. Другие ID не принимаются:
// удаление возможно только после успешного dry-run с пятью новыми карточками.
// Для этой операции разрешены все рынки и реальный кф от 1.20, но safe/p≥minLegP
// и остальные общие проверки сохраняются; обычная генерация использует 1.25 и строгие фильтры.
const EXPRESS_REPLACEMENT_DELETE_IDS = ["20813-1", "20812-6"] as const;
const EXPRESS_REPLACEMENT_OPTIONS = { includeAllMarkets: true, minOdds: 1.2, includeInternalHighConfidence: true };

export async function runExpressReplacement(dryRun: boolean, minLegP: number) {
  await boot();
  await pullChanges();
  const now = Date.now();
  const targetDay = mskDay(now) + 1;
  const deleteIds = [...EXPRESS_REPLACEMENT_DELETE_IDS];
  const excluded = new Set<string>(deleteIds);
  const have = activeExpresses(now).filter((x) => !excluded.has(x.id));
  const dayEnd = (targetDay + 1) * DAY - 3 * HOUR;
  // Не смешиваем оставшиеся матчи текущего дня с карточками завтрашнего дня.
  const events = expressEvents(now, true).filter(({ ev }) => mskDay(ev.ts) === targetDay);
  const factors = expressFactors();
  const candidateCount = expressCandidateSummary(events, now, dayEnd, factors, minLegP, EXPRESS_REPLACEMENT_OPTIONS).length;
  const unadjustedCandidates = expressCandidateSummary(events, now, dayEnd, [], minLegP, EXPRESS_REPLACEMENT_OPTIONS);
  const factorByKey = new Map(factors.map((f) => [f.key, f.k]));
  const unadjustedCandidateDetails = unadjustedCandidates.map((candidate) => {
    const factor = Math.min(1, factorByKey.get(`${candidate.cat}:${candidate.market}`) ?? 1);
    return {
      ...candidate,
      factor,
      adjustedP: candidate.p * factor,
    };
  });
  const generated = buildExpresses(have, events, now, targetDay, dayEnd, factors, minLegP, { ...EXPRESS_REPLACEMENT_OPTIONS, canonicalKey: canonicalExpressKey });
  const ready = generated.length === 5;
  const eventCount = new Set(events.map(({ ev }) => ev.key)).size;
  const mainCandidateCount = unadjustedCandidates.filter((candidate) => candidate.source === "main").length;
  const internalCandidateCount = unadjustedCandidates.filter((candidate) => candidate.source === "internal").length;
  const result = {
    ok: dryRun || ready,
    dryRun,
    oneTime: true,
    minLegP,
    includeAllMarkets: EXPRESS_REPLACEMENT_OPTIONS.includeAllMarkets,
    minOdds: EXPRESS_REPLACEMENT_OPTIONS.minOdds,
    ready,
    targetDay,
    deleteIds,
    eventCount,
    predictionCount: events.length,
    candidateCount,
    mainCandidateCount,
    internalCandidateCount,
    unadjustedCandidateCount: unadjustedCandidates.length,
    unadjustedCandidates: unadjustedCandidateDetails,
    existingTomorrow: have.filter((x) => x.day === targetDay).map((x) => ({ id: x.id, status: x.status })),
    generated: generated.map((x) => ({
      id: x.id,
      day: x.day,
      p: x.p,
      odds: x.odds,
      legs: x.legs.map((l) => ({ key: l.key, ts: l.ts, status: l.status, market: l.market, sel: l.sel, line: l.line, unit: l.unit ?? null, label: l.label, p: l.p, odds: l.odds })),
    })),
    deleted: [] as string[],
  };
  if (dryRun || !ready) return result;

  // Транзакция не даёт оставить удалённые старые карточки без замены или
  // частично сохранённый набор новых. Конфликт ID также отменяет всю операцию.
  if (hasDb) {
    await db.transaction(async (tx) => {
      for (const x of generated) {
        const inserted = await tx
          .insert(expresses)
          .values({ id: x.id, day: x.day, createdAt: new Date(x.createdAt), payload: x, status: x.status, updatedAt: new Date() })
          .onConflictDoNothing()
          .returning({ id: expresses.id });
        if (inserted.length !== 1) throw new Error(`Express ${x.id} already exists`);
      }
      const removed = await tx.delete(expresses).where(inArray(expresses.id, deleteIds)).returning({ id: expresses.id });
      if (removed.length !== deleteIds.length) throw new Error("Both replacement source expresses must exist");
    });
  }
  for (const x of generated) S.express.set(x.id, x);
  for (const id of deleteIds) S.express.delete(id);
  touch();
  return { ...result, deleted: deleteIds };
}

// Ежедневная вечерняя генерация использует те же исключения, что разовая
// замена, но не удаляет чужие карточки и не меняет обычные прогнозы.
const DAILY_EXPRESS_TARGET = 5;
const DAILY_EXPRESS_MIN_LEG_P = 0.8;
const DAILY_EXPRESS_OPTIONS = {
  includeAllMarkets: true,
  includeInternalHighConfidence: true,
  minOdds: 1.2,
  targetTotal: DAILY_EXPRESS_TARGET,
} as const;
function dailyGeneratedView(generated: Express[]) {
  return generated.map((x) => ({
    id: x.id,
    day: x.day,
    kind: x.kind ?? "daily",
    selectionStage: x.selectionStage ?? null,
    legCount: x.legs.length,
    p: x.p,
    odds: x.odds,
    legs: x.legs.map((l) => ({
      key: l.key,
      ts: l.ts,
      status: l.status,
      market: l.market,
      sel: l.sel,
      line: l.line,
      unit: l.unit ?? null,
      label: l.label,
      p: l.p,
      odds: l.odds,
      real: l.real,
      cat: l.cat,
    })),
  }));
}

const superExpressLegMetadata = {
  // Legacy field retained for older consumers; it describes confident only.
  legsPerExpress: SUPER_EXPRESS_LEGS,
  legsByKind: {
    "super-confident": { min: SUPER_EXPRESS_LEGS, max: SUPER_EXPRESS_LEGS, counts: [SUPER_EXPRESS_LEGS] },
    "super-luck": { min: SUPER_LUCK_MIN_LEGS, max: SUPER_LUCK_MAX_LEGS, counts: SUPER_LUCK_LEG_COUNTS },
  },
  combinedOddsMinByKind: { "super-luck": SUPER_LUCK_MIN_COMBINED_ODDS },
};

export type DailyExpressTarget = "today" | "tomorrow";

function validDailyExpress(x: Express): boolean {
  const keys = x.legs.map((leg) => canonicalExpressKey(leg.key));
  return x.legs.length === LEGS && new Set(keys).size === LEGS;
}

/**
 * Доводит выбранный МСК-день до пяти карточек. Существующие карточки не
 * удаляются и не меняются; новая карточка создаётся только из трёх событий
 * целевого дня. Повторные вызовы не создают дубли: перед записью заново
 * читает таблицу внутри transaction и блокирует параллельную генерацию.
 */
async function generateDailyExpresses(
  dryRun: boolean,
  now: number,
  sync = true,
  target: DailyExpressTarget = "tomorrow",
  force = false,
) {
  if (sync) await pullChanges();
  const targetDay = mskDay(now) + (target === "today" ? 0 : 1);
  const localExisting = activeExpresses(now).filter((x) => x.day === targetDay);
  const localView = localExisting.map((x) => ({ id: x.id, status: x.status }));
  const inWindow = isDailyExpressWindow(now);
  if (!force && !inWindow) {
    const localReady = localExisting.length === DAILY_EXPRESS_TARGET && localExisting.every(validDailyExpress);
    return {
      ok: dryRun || localReady,
      dryRun,
      daily: true,
      target,
      targetDay,
      inWindow: false,
      forced: force,
      ready: localReady,
      existingTarget: localView,
      existingTomorrow: localView,
      targetCards: dailyGeneratedView(localExisting),
      generated: [],
      written: false,
      deleted: [] as string[],
      reason: localReady ? "target-reached" : "outside-window",
    };
  }

  const dayEnd = (targetDay + 1) * DAY - 3 * HOUR;
  const events = expressEvents(now, true).filter(({ ev }) => mskDay(ev.ts) === targetDay);
  const factors = expressFactors();
  const candidateList = expressCandidateSummary(events, now, dayEnd, factors, DAILY_EXPRESS_MIN_LEG_P, DAILY_EXPRESS_OPTIONS);
  const candidateEventKeys = [...new Set(candidateList.map((candidate) => canonicalExpressKey(candidate.key)))];
  const candidatePickKeys = new Set(candidateList.map((candidate) =>
    `${canonicalExpressKey(candidate.key)}|${candidate.source}|${candidate.market}|${candidate.sel}|${candidate.line ?? "null"}|${candidate.unit ?? "null"}`,
  ));
  const highConfidence = events.filter(({ ev, pick, status }) =>
    status === "pending" && ev.state === "pre" && ev.ts > now + 25 * 60_000 && ev.ts < dayEnd &&
    expressPickConfidence(pick) >= 0.8 && pick.odds != null && pick.odds >= DAILY_EXPRESS_OPTIONS.minOdds,
  );
  const highConfidenceInternal = highConfidence.filter(({ source }) => source === "internal");
  const highConfidenceEventKeys = [...new Set(highConfidence.map(({ ev }) => canonicalExpressKey(ev.key)))];
  const highConfidenceInternalEventKeys = [...new Set(highConfidenceInternal.map(({ ev }) => canonicalExpressKey(ev.key)))];
  const factorByKey = new Map(factors.map((factor) => [factor.key, factor.k]));
  const highConfidenceExcluded = highConfidenceInternal
    .filter(({ ev, pick }) => !candidatePickKeys.has(
      `${canonicalExpressKey(ev.key)}|internal|${pick.market}|${pick.sel}|${pick.line ?? "null"}|${pick.unit ?? "null"}`,
    ))
    .slice(0, 40)
    .map(({ ev, pick }) => {
      const factor = Math.min(1, factorByKey.get(`${ev.cat}:${pick.market}`) ?? 1);
      const confidence = expressPickConfidence(pick);
      return {
        key: canonicalExpressKey(ev.key), cat: ev.cat, p: pick.p, pRaw: pick.pRaw ?? null,
        confidence, odds: pick.odds,
        market: pick.market, sel: pick.sel, line: pick.line, factor, adjustedP: confidence, factorApplied: false,
        uncertain: Boolean(pick.uncertain), pStat: pick.pStat ?? null, noVigP: pick.noVigP,
        edge: pick.edge ?? null, ev: pick.ev ?? null, published: pick.published, lowConf: Boolean(pick.lowConf),
      };
    });
  let buildAttempts: ExpressBuildAttempt[] = [];
  const build = (have: Express[]) => {
    buildAttempts = [];
    // В общей таблице могут уже лежать super-карточки. Они не должны
    // увеличивать target обычных экспрессов или блокировать их ноги.
    const regularHave = have.filter((x) => !isSuperExpress(x));
    const existing = regularHave.filter((x) => x.day === targetDay && !isStalePendingExpress(x, now));
    const used = new Set(
      regularHave
        .filter((x) => !isStalePendingExpress(x, now) && x.status === "pending")
        .flatMap((x) => x.legs.filter((leg) => leg.status === "pending").map((leg) => canonicalExpressKey(leg.key))),
    );
    const availableCandidateEventKeys = [...new Set(
      candidateList
        .filter((candidate) => !used.has(canonicalExpressKey(candidate.key)))
        .map((candidate) => canonicalExpressKey(candidate.key)),
    )];
    const needed = Math.max(0, DAILY_EXPRESS_TARGET - existing.length);
    const generated = needed > 0
      ? buildExpresses(regularHave, events, now, targetDay, dayEnd, factors, DAILY_EXPRESS_MIN_LEG_P, {
          ...DAILY_EXPRESS_OPTIONS,
          canonicalKey: canonicalExpressKey,
          ensureTarget: true,
          onAttempt: (attempt) => { buildAttempts.push(attempt); },
        })
      : [];
    const validExisting = existing.every(validDailyExpress);
    const complete = generated.every(validDailyExpress);
    const ready = validExisting && complete && existing.length + generated.length === DAILY_EXPRESS_TARGET && generated.length === needed;
    return { existing, generated, needed, ready, validExisting, availableCandidateEventKeys, buildAttempts };
  };
  const makeResult = (batch: ReturnType<typeof build>, written: boolean) => {
    const targetCards = [...batch.existing, ...batch.generated];
    const reason = batch.ready
      ? batch.generated.length === 0 && batch.existing.length === DAILY_EXPRESS_TARGET
        ? "target-reached"
        : undefined
      : !batch.validExisting
        ? "invalid-existing"
        : batch.existing.length > DAILY_EXPRESS_TARGET
          ? "target-exceeded"
          : "insufficient-candidates";
    return {
      ok: dryRun || batch.ready,
      dryRun,
      daily: true,
      target,
      minLegP: DAILY_EXPRESS_MIN_LEG_P,
      includeAllMarkets: DAILY_EXPRESS_OPTIONS.includeAllMarkets,
      minOdds: DAILY_EXPRESS_OPTIONS.minOdds,
      targetTotal: DAILY_EXPRESS_TARGET,
      buildAttempts: batch.buildAttempts,
      ready: batch.ready,
      targetDay,
      inWindow,
      forced: force,
      eventCount: new Set(events.map(({ ev }) => ev.key)).size,
      predictionCount: events.length,
      candidateCount: candidateEventKeys.length,
      candidatePickCount: candidateList.length,
      candidateEventKeys,
      candidateDetails: candidateList.map((candidate) => ({
        key: canonicalExpressKey(candidate.key), source: candidate.source, cat: candidate.cat,
        p: candidate.p, pRaw: candidate.pRaw, confidence: candidate.confidence,
        score: candidate.score, market: candidate.market, sel: candidate.sel,
        line: candidate.line, unit: candidate.unit, odds: candidate.odds, pStat: candidate.pStat,
        noVigP: candidate.noVigP, edge: candidate.edge, ev: candidate.ev,
      })),
      highConfidenceEventCount: highConfidenceEventKeys.length,
      highConfidencePickCount: highConfidence.length,
      highConfidenceInternalEventCount: highConfidenceInternalEventKeys.length,
      highConfidenceInternalPickCount: highConfidenceInternal.length,
      candidateInternalPickCount: candidateList.filter((candidate) => candidate.source === "internal").length,
      candidateInternalEventCount: new Set(candidateList.filter((candidate) => candidate.source === "internal").map((candidate) => canonicalExpressKey(candidate.key))).size,
      highConfidenceExcluded,
      availableCandidateCount: batch.availableCandidateEventKeys.length,
      availableCandidateEventKeys: batch.availableCandidateEventKeys,
      existingTarget: batch.existing.map((x) => ({ id: x.id, status: x.status })),
      // Старое поле оставлено для совместимости с существующими workflows.
      existingTomorrow: batch.existing.map((x) => ({ id: x.id, status: x.status })),
      targetCards: dailyGeneratedView(targetCards),
      generated: dailyGeneratedView(batch.generated),
      written,
      deleted: [] as string[],
      reason,
    };
  };

  if (dryRun || !hasDb) {
    const batch = build(activeExpresses(now));
    const written = !dryRun && batch.ready && batch.generated.length > 0;
    if (written) {
      for (const x of batch.generated) await saveExpress(x, true);
      touch();
    }
    return makeResult(batch, written);
  }

  const applied = await db.transaction(async (tx) => {
    // Один transaction на целевой день в всех serverless-инстанцах.
    await tx.execute(sql`select pg_advisory_xact_lock(${targetDay}::bigint)`);
    const rows = await tx.select().from(expresses);
    const remote = rows.map((row) => row.payload as Express);
    const byId = new Map(remote.map((x) => [x.id, x]));
    // Локальные unsaved карточки других дней нужны для used, но целевой день
    // считаем строго по БД, чтобы не засчитать несохранённый дубль.
    for (const [id, x] of S.express) if (!byId.has(id) && x.day !== targetDay) byId.set(id, x);
    const batch = build([...byId.values()]);
    if (!batch.ready || batch.generated.length === 0) return { batch, remote, inserted: [] as Express[] };
    for (const x of batch.generated) {
      const inserted = await tx
        .insert(expresses)
        .values({ id: x.id, day: x.day, createdAt: new Date(x.createdAt), payload: x, status: x.status, updatedAt: new Date() })
        .onConflictDoNothing()
        .returning({ id: expresses.id });
      if (inserted.length !== 1) throw new Error(`Express ${x.id} already exists`);
    }
    return { batch, remote, inserted: batch.generated };
  });
  for (const x of applied.remote) S.express.set(x.id, x);
  for (const x of applied.inserted) S.express.set(x.id, x);
  if (applied.inserted.length > 0) touch();
  return makeResult(applied.batch, applied.inserted.length > 0);
}

/**
 * Вечерняя генерация двух super-карточек. Использует ту же таблицу expresses,
 * но payload.kind отделяет их от обычных карточек. Settled/started истории не
 * перезаписываются; только invalid pending luck может быть заменён до старта.
 * Partial batch сохраняется, чтобы следующий проход мог добить недостающий
 * тип без дублей.
 */
async function generateDailySuperExpresses(
  dryRun: boolean,
  now: number,
  sync = true,
  target: DailyExpressTarget = "tomorrow",
  force = false,
) {
  if (sync) await pullChanges();
  const targetDay = mskDay(now) + (target === "today" ? 0 : 1);
  const localExisting = activeSuperExpresses(now).filter((x) => x.day === targetDay);
  const localView = localExisting.map((x) => ({ id: x.id, status: x.status, kind: x.kind }));
  const inWindow = isDailyExpressWindow(now);
  const localReady = SUPER_EXPRESS_KINDS.every((kind) => {
    const cards = localExisting.filter((x) => isExpressKind(x, kind));
    return cards.length === 1 && validSuperExpress(cards[0], kind, canonicalExpressKey);
  });
  if (!force && !inWindow) {
    return {
      ok: dryRun || localReady,
      dryRun,
      super: true,
      daily: true,
      target,
      targetDay,
      inWindow: false,
      forced: force,
      ready: localReady,
      targetTotal: 2,
      ...superExpressLegMetadata,
      existingTarget: localView,
      targetCards: dailyGeneratedView(localExisting),
      generated: [],
      written: false,
      deleted: [] as string[],
      reason: localReady ? "target-reached" : "outside-window",
    };
  }

  const dayEnd = (targetDay + 1) * DAY - 3 * HOUR;
  const events = expressEvents(now, true).filter(({ ev }) => mskDay(ev.ts) === targetDay);
  const factors = expressFactors();
  const build = (have: Express[]): SuperExpressBatchResult => buildSuperBatch(
    have.filter((x) => isSuperExpress(x)),
    events,
    now,
    targetDay,
    dayEnd,
    factors,
    canonicalExpressKey,
  );
  const makeResult = (batch: SuperExpressBatchResult, written: boolean) => ({
    ok: dryRun || batch.ready,
    dryRun,
    super: true,
    daily: true,
    target,
    targetDay,
    inWindow,
    forced: force,
    ready: batch.ready,
    targetTotal: 2,
    ...superExpressLegMetadata,
    rules: SUPER_EXPRESS_RULES,
    buildAttempts: batch.attempts,
    eventCount: new Set(events.map(({ ev }) => ev.key)).size,
    predictionCount: events.length,
    existingTarget: batch.existing.map((x) => ({ id: x.id, status: x.status, kind: x.kind })),
    existingTomorrow: batch.existing.map((x) => ({ id: x.id, status: x.status, kind: x.kind })),
    replaced: batch.replaced.map((x) => ({ id: x.id, status: x.status, kind: x.kind })),
    targetCards: dailyGeneratedView(batch.targetCards),
    generated: dailyGeneratedView(batch.generated),
    types: Object.fromEntries(SUPER_EXPRESS_KINDS.map((kind: SuperExpressKind) => [kind, {
      ready: batch.byKind[kind].ready,
      stage: batch.byKind[kind].stage ?? null,
      existing: batch.byKind[kind].existing.length,
      generated: batch.byKind[kind].generated.length,
      reason: batch.byKind[kind].reason ?? null,
    }])),
    written,
    deleted: [] as string[],
    reason: batch.ready
      ? batch.generated.length === 0 ? "target-reached" : undefined
      : batch.reason,
  });

  if (dryRun || !hasDb) {
    const batch = build(activeSuperExpresses(now));
    // A replacement is written only as part of a complete, freshly validated
    // batch. Other partial super generation keeps its existing behavior.
    const written = !dryRun && batch.generated.length > 0 && (batch.replaced.length === 0 || batch.ready);
    if (written) {
      const replacedIds = new Set(batch.replaced.map((x) => x.id));
      for (const x of batch.generated) await saveExpress(x, !replacedIds.has(x.id));
      touch();
    }
    return makeResult(batch, written);
  }

  const applied = await db.transaction(async (tx) => {
    // Та же блокировка дня, что у обычной генерации: параллельные cron не
    // могут оба посчитать один targetDay и вставить дубли.
    await tx.execute(sql`select pg_advisory_xact_lock(${targetDay}::bigint)`);
    const rows = await tx.select().from(expresses);
    const remote = rows.map((row) => row.payload as Express);
    const byId = new Map(remote.map((x) => [x.id, x]));
    for (const [id, x] of S.express) {
      if (!byId.has(id) && x.day !== targetDay && isSuperExpress(x)) byId.set(id, x);
    }
    const batch = build([...byId.values()]);
    if (batch.generated.length === 0 || (batch.replaced.length > 0 && !batch.ready)) {
      return { batch, remote, writtenCards: [] as Express[] };
    }
    const replacements = new Map(batch.replaced.map((x) => [x.id, x]));
    const writtenCards: Express[] = [];
    for (const x of batch.generated) {
      const previous = replacements.get(x.id);
      if (previous) {
        // Compare the complete old payload as well as status. If settlement or
        // another writer changed the row after the dry-run snapshot, abort the
        // transaction instead of overwriting a result.
        const updated = await tx
          .update(expresses)
          .set({ day: x.day, payload: x, status: x.status, updatedAt: new Date() })
          .where(and(
            eq(expresses.id, x.id),
            eq(expresses.status, "pending"),
            sql`${expresses.payload} = ${JSON.stringify(previous)}::jsonb`,
          ))
          .returning({ id: expresses.id });
        if (updated.length !== 1) throw new Error(`Super express ${x.id} changed; replacement refused`);
      } else {
        const inserted = await tx
          .insert(expresses)
          .values({ id: x.id, day: x.day, createdAt: new Date(x.createdAt), payload: x, status: x.status, updatedAt: new Date() })
          .onConflictDoNothing()
          .returning({ id: expresses.id });
        if (inserted.length !== 1) throw new Error(`Super express ${x.id} already exists`);
      }
      writtenCards.push(x);
    }
    return { batch, remote, writtenCards };
  });
  for (const x of applied.remote) S.express.set(x.id, x);
  for (const x of applied.writtenCards) S.express.set(x.id, x);
  if (applied.writtenCards.length > 0) touch();
  return makeResult(applied.batch, applied.writtenCards.length > 0);
}

/** Scoped dry-run/apply для текущего или завтрашнего дня без полного cron. */
export async function runDailyExpressGeneration(
  dryRun = true,
  now?: number,
  target: DailyExpressTarget = "tomorrow",
  force = false,
) {
  await boot();
  const at = now ?? Date.now();
  // Не даём daily apply опираться на память после неудачного restore: в ней
  // могут отсутствовать существующие карточки и часть прогнозов. Dry-run тоже
  // возвращает явную причину, а не необоснованный insufficient-candidates.
  if (hasDb && (!S.storageRestored || S.storageError)) {
    return {
      ok: dryRun,
      dryRun,
      daily: true,
      target,
      targetDay: mskDay(at) + (target === "today" ? 0 : 1),
      inWindow: isDailyExpressWindow(at),
      forced: force,
      ready: false,
      reason: "storage-unavailable",
      storageError: S.storageError ?? "storage-not-restored",
      written: false,
      deleted: [] as string[],
      generated: [],
      targetCards: [],
    };
  }
  const result = await generateDailyExpresses(dryRun, at, true, target, force);
  // Сохраняем старый ответ и его поля для существующих workflows, а super
  // возвращаем отдельным вложенным результатом.
  let superExpress: unknown;
  try {
    superExpress = await generateDailySuperExpresses(dryRun, at, false, target, force);
  } catch (error) {
    // Новый блок не должен стать причиной падения старого вечернего cron.
    superExpress = { ok: false, super: true, ready: false, reason: "generation-error", error: String(error).slice(0, 300) };
  }
  return { ...result, superExpress };
}

/** Ручной dry-run/apply только для новогоднего блока. */
export async function runSuperExpressGeneration(
  dryRun = true,
  now?: number,
  target: DailyExpressTarget = "tomorrow",
  force = false,
) {
  await boot();
  const at = now ?? Date.now();
  if (hasDb && (!S.storageRestored || S.storageError)) {
    return {
      ok: dryRun,
      dryRun,
      super: true,
      daily: true,
      target,
      targetDay: mskDay(at) + (target === "today" ? 0 : 1),
      inWindow: isDailyExpressWindow(at),
      forced: force,
      ready: false,
      reason: "storage-unavailable",
      storageError: S.storageError ?? "storage-not-restored",
      written: false,
      deleted: [] as string[],
      generated: [],
      targetCards: [],
    };
  }
  return generateDailySuperExpresses(dryRun, at, true, target, force);
}

function recalibratePlatt() {
  const byCat = new Map<string, { pRaw: number; y: 0 | 1 }[]>();
  for (const r of canonicalPredictionRows()) {
    if ((r.status !== "won" && r.status !== "lost") || !rowPredictionAllowed(r)) continue;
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
      reconcileEsportsEvents();
      const now = Date.now();
      // Pending upcoming-B.League вне лимита не должен дождаться финиша
      // и затем попасть в историю/банк как обычный завершённый прогноз.
      for (const row of canonicalPredictionRows()) {
        const ev = S.events.get(row.eventKey);
        if (ev && row.status === "pending" && !bLeaguePredictionAllowed(ev)) await dropPendingPrediction(ev);
      }
      // Матч без доигранного результата, который раньше засчитали как обычный: исправляем на возврат
      const unplayed = (p: Row) => {
        const ev = p.status === "won" || p.status === "lost" ? S.events.get(p.eventKey) : null;
        return Boolean(ev && notPlayed(ev));
      };
      const list = canonicalPredictionRows()
        .filter((p) => rowPredictionAllowed(p) && p.commence.getTime() < now && (p.status === "pending" || unplayed(p)))
        .sort((a, b) => +a.commence - +b.commence);
      let changed = false;
      let changedElsewhere = false;

      for (const row of list) {
        const ev = S.events.get(row.eventKey);
        const old = now - +row.commence > 2 * DAY;
        let status: PickStatus;
        if (ev?.state === "post") status = settle(ev, row.pick);
        // Матч так и не начался (источник всё ещё показывает «до матча» без счёта
        // спустя 4 часа после запланированного старта — как Шилов и Пришакариу
        // в Анталье 25.12.2026): прогноз не должен висеть в pending двое суток,
        // пока не сработает общий порог old. Время берём из ev.ts: если источник
        // переносит матч, ад обновляется и отсчёт начинается заново.
        else if (
          old ||
          (ev?.state === "off" && now - +row.commence > 3 * HOUR) ||
          (ev?.state === "pre" && ev.hs == null && ev.as == null && now - ev.ts > 4 * HOUR)
        )
          status = "void";
        else continue;

        const next: Row = {
          ...row,
          status,
          scoreHome: ev?.hs ?? null,
          scoreAway: ev?.as ?? null,
          settledAt: new Date(),
        };
  if (hasDb) {
    let claimed: { key: string }[] | null = null;
    try {
      claimed = await db
        .update(predictions)
        .set({
          status,
          scoreHome: next.scoreHome,
          scoreAway: next.scoreAway,
          settledAt: next.settledAt,
          closeOdds: next.closeOdds,
        })
        .where(and(eq(predictions.eventKey, row.eventKey), eq(predictions.status, row.status)))
        .returning({ key: predictions.eventKey });
    } catch {
      // БД недоступна: считаем результат локально, сохраним при следующем успешном проходе
      claimed = [{ key: row.eventKey }];
    }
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

        if (status === "void" || row.pick.lowConf) continue;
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
          ev?.leagueKey,
          ev?.league ?? row.league,
        );

        if (row.retro) continue;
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
      // Завершённые события без строки прогноза (воркер не успел/не взял):
      // сразу после финиша собираем retro-прогноз из уже кэшированной
      // аналитики, чтобы банк и разбор промахов обновились без ожидания.
      // predict() вернёт null, если ничего не дотягивает до 65% — слабой
      // оценки после финиша не показываем.
      let retroBuilt = 0;
      for (const ev of S.events.values()) {
        // API-only tennis has no Flashscore ref and therefore no H2H/odds/
        // rankings input. Do not call those sources with an undefined ref.
        if (ev.kind !== "sport" || ev.state !== "post" || isSportScoreOnly(ev) || (ev.cat === "tennis" && !ev.ref) || S.preds.has(ev.key)) continue;
        if (ev.ts < now - 24 * HOUR) continue;
        let en = S.enrich.get(ev.key);
        if (!en) {
          // Воркер не успел до финиша: собираем аналитику прямо здесь, иначе
          // проигрыш не попадёт ни в банк, ни в разбор ошибок. Лимит на проход —
          // остальные догонят следующие вызовы (кэш снимка 60 с).
          if (retroBuilt >= 4 || now - (S.tried.get(`retro-en-${ev.key}`) ?? 0) < 10 * 60_000) continue;
          retroBuilt++;
          try {
            en = await buildEnrich(ev);
            S.enrich.set(ev.key, en);
          } catch (e) {
            S.tried.set(`retro-en-${ev.key}`, now);
            log("retro-аналитика:", String(e).slice(0, 120));
            continue;
          }
        }
        try {
          await applyPick(ev, en);
          changed = true;
        } catch (e) {
          log("retro-прогноз:", String(e).slice(0, 120));
        }
      }
      if (changed) {
        recalibratePlatt();
        await setMeta("model_v6", S.model);
        touch();
      } else if (changedElsewhere) touch();
      // Пустое хранилище не должно отключать сборку: новые экспрессы нужно
      // создать из уже рассчитанных прогнозов, даже если раньше их не было.
      await manageExpresses();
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
        express: [...S.express.entries()],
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
  try {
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
          // Состояние в БД никогда не откатывается: устаревший «pre» с другого
          // экземпляра не должен затирать уже записанный лайв/финиш
          // Состояние и счёт в БД никогда не откатываются: устаревший «pre» с другого
          // экземпляра не должен затирать уже записанный лайв/финиш, а внутри
          // одного состояния старый счёт (1:0) — свежий (2:0).
          // An authoritative LiveTennisAPI terminal transition from pre/in may
          // replace a live or partial score (or arrive with no score at all), so
          // it is exempt from the score-total guard below. Terminal-to-terminal
          // writes and ordinary stale scores remain protected.
          setWhere: sql`(case excluded.payload->>'state' when 'in' then 1 when 'pre' then 0 else 2 end) >= (case ${eventsCache.payload}->>'state' when 'in' then 1 when 'pre' then 0 else 2 end)
            and (
              coalesce((excluded.payload->>'hs')::int, -1) + coalesce((excluded.payload->>'as')::int, -1) >= coalesce((${eventsCache.payload}->>'hs')::int, -1) + coalesce((${eventsCache.payload}->>'as')::int, -1)
              or (
                excluded.payload->>'ltaId' is not null
                and excluded.payload->>'state' in ('post', 'off')
                and (${eventsCache.payload}->>'state') in ('pre', 'in')
              )
            )`,
        });
  } catch (e) {
    // Оставляем ключи в dirty: повторим сохранение, когда БД вернётся
    log("сохранение в БД не удалось:", String(e).slice(0, 160));
    return;
  }
  // Готовые карточки (тяжёлые блоки: H2H, таблица, лидеры, травмы) — в отдельную
  // таблицу по одной строке на событие, чтобы /api/event/[id] читал 1 запись.
  const snaps = rows
    .filter((r) => r.detail)
    .map((r) => ({
      eventId: r.key,
      status: (S.events.get(r.key) as EvFull | undefined)?.state ?? "pre",
      payload: { ev: view(r.payload as EvFull, true), detail: r.detail, ready: true },
      updatedAt: new Date(),
    }));
  if (snaps.length) {
    await db
      .insert(eventSnapshots)
      .values(snaps)
      .onConflictDoUpdate({ target: eventSnapshots.eventId, set: { status: sql`excluded.status`, payload: sql`excluded.payload`, updatedAt: new Date() } })
      .catch(() => {});
  }
  for (const k of keys) S.dirty.delete(k);
}

async function prune() {
  const limit = Date.now() - 8 * DAY;
  await pruneCache();
  if (hasDb) await db.delete(eventsCache).where(lt(eventsCache.commence, new Date(limit)));
  for (const [k, e] of S.events) if (e.ts < limit) for (const m of [S.events, S.enrich, S.detail, S.tried]) m.delete(k);
}

// ---------- Сборка аналитики страницы события (EventAnalytics) ----------

function fresh(ev: EvFull, d?: Detail): boolean {
  if (!d || S.detailJobs.has(ev.key)) return false;
  if (sportScoreOddsRefreshDue(ev, S.enrich.get(ev.key)) || sportScoreStateRefreshDue(ev)) return false;
  // Запись от прошлой версии: в ней ещё нет потерь и проверок источников
  if (ev.kind === "sport" ? d.losses === undefined || (d.losses && !d.losses.judged) : !d.leaderChecks?.length) return false;
  if (ev.kind === "esport") return d.enrich?.at === S.enrich.get(ev.key)?.at;
  const age = Date.now() - d.at;
  if (ev.state === "in") return age < 60_000;
  // Карточка, построенная до финиша, не свежая: в ней рекомендации ещё «ожидаются»
  if (ev.state === "post") return d.at > (ev.finishedAt ?? ev.ts) && age < DAY;
  // Пересчитали прогноз — обновляем и страницу матча
  if ((S.enrich.get(ev.key)?.at ?? 0) > d.at) return false;
  return age < (ev.ts - Date.now() < 95 * 60_000 ? 10 * 60_000 : 3 * HOUR);
}

function buildRecommendations(
  ev: EvFull,
  p: Pick | null,
  displayRecs: NonNullable<Pick["recs"]> = [],
): RecView[] {
  // displayRecs — более широкий список только для страницы события. Он не
  // подменяет p.recs, которое используется для внутренней сборки экспрессов.
  // Главный прогноз добавляем как оценку, даже если старый кэш не сохранил recs.
  const source: NonNullable<Pick["recs"]> = [...displayRecs, ...(p?.recs ?? [])];
  if (p) {
    source.push({
      market: p.market,
      sel: p.sel,
      label: p.label,
      line: p.line,
      unit: p.unit ?? null,
      p: p.p,
      pRaw: p.pRaw,
      pStat: p.pStat,
      noVigP: p.noVigP,
      odds: p.odds,
      fair: p.fair,
      book: p.book,
      edge: p.edge,
      ev: p.ev,
      safe: p.published,
    });
  }
  const seen = new Set<string>();
  const raw = source.filter((r) => {
    const key = `${r.market}:${r.sel}:${r.line ?? "null"}:${r.unit ?? "null"}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return raw
    .sort((a, b) => b.p - a.p)
    .map((r) => ({
      ...r,
      status: ev.state === "post" ? settle(ev, r) : "pending",
    }));
}

function buildTennisBlock(ev: EvFull, en: Enrich | null): Detail["tennis"] {
  if (ev.cat !== "tennis") return null;
  const apiOnly = ev.source === "LiveTennisAPI" || ev.source === "SportScore";
  const sportScoreOnly = ev.source === "SportScore";
  const surf = ev.surface ?? (apiOnly ? "Не указано" : "Хард");
  const rk = en?.tennisRanks;
  const isWomen = /wta|women|женщин/i.test(`${ev.league} ${ev.ref?.url ?? ""}`);
  const tour = apiOnly ? (sportScoreOnly ? "SportScore" : "LiveTennisAPI") : isWomen ? "WTA" : /atp/i.test(`${ev.league} ${ev.ref?.url ?? ""}`) ? "ATP" : "ITF / Challenger";

  const makeProf = (games: Game[], rank: number | null, points: number | null, country?: string | null, flag?: string | null): TennisProfile => {
    const w = games.filter((g) => gameResult(g) === "W").length;
    const l = games.filter((g) => gameResult(g) === "L").length;
    const sg = games.filter((g) => !g.surface || g.surface === surf);
    const sw = sg.filter((g) => gameResult(g) === "W").length;
    const sl = sg.filter((g) => gameResult(g) === "L").length;
    const setsWon = games.reduce((s, g) => s + g.gf, 0);
    const setsLost = games.reduce((s, g) => s + g.ga, 0);
    return {
      rank,
      points,
      country: country ?? null,
      flag: flag ?? countryFlagUrl(country),
      seasonWL: games.length ? `${w}В – ${l}П` : "нет матчей",
      surface: surf,
      surfaceWL: !apiOnly && sg.length ? `${sw}В – ${sl}П (${surf.toLowerCase()})` : apiOnly ? "Без данных" : "0В – 0П",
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
      name: apiOnly
        ? sportScoreOnly
          ? rk?.source ?? "SportScore · форма/H2H, без рейтинга"
          : "LiveTennisAPI · без рейтинга в бесплатном тарифе"
        : rk?.source ?? `${tour} Rankings · Flashscore`,
      status: rk?.hRank || rk?.aRank || (en?.home.length ?? 0) > 0 ? "ok" : "fallback",
    },
  };
}

function baseDetail(ev: EvFull, rawEn: Enrich | null, includeDisplayRecs = false): Detail {
  const en = sanitizeEnrich(rawEn);
  const row = S.preds.get(ev.key);
  const predictionAllowed = bLeaguePredictionAllowed(ev);
  const suppressed = isSuppressedPick(ev);
  const canPredict = predictionAllowed && !suppressed && canComputePrediction(ev, en) && Boolean(en);
  // Если в сохранённом прогнозе осталось меньше трёх оценок, пересчитываем
  // только display-список. Главный прогноз и внутренние ноги экспрессов не меняем.
  const needsDisplayRecs = !row?.pick || (row.pick.recs?.length ?? 0) < 3;
  let displayRecs: NonNullable<Pick["recs"]> = [];
  const shouldCompute = canPredict && Boolean(en) && (!row?.pick || (includeDisplayRecs && needsDisplayRecs));
  const computed = shouldCompute && en
    ? predict(ev, en, S.model, Date.now(), includeDisplayRecs
        ? (recs) => {
            displayRecs = recs;
          }
        : undefined)
    : null;
  const pick = !predictionAllowed || suppressed ? null : (row?.pick ?? computed);
  const m = predictionAllowed && canComputePrediction(ev, en) && en ? statModel(ev.cat, en, ev.bo, ev.surface, S.model.learned, ev.ts) : null;
  let probs: Detail["probs"] = m ? { h: m.h, d: ev.cat === "football" || ev.cat === "hockey" ? m.d : null, a: m.a } : null;
  let noVigProbs: Detail["noVigProbs"] = null;

  const modelOdds = en?.modelOdds === undefined ? en?.odds : en?.modelOdds;
  const b = modelOdds?.books?.[0];
  const ot = modelOdds?.ot?.[0];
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

  // В хоккее ставка на победу считается с овертаймом, а полоса показывает основное время
  if (pick?.winP && ev.cat !== "hockey") probs = pick.winP;

  const rest = computeRest(ev.ts, en?.home ?? [], en?.away ?? [], S.model.learned?.restWeight ?? CONFIG.restBaseWeight, ev.home, ev.away);

  return {
    at: 0,
    enrich: en,
    rest,
    recommendations: buildRecommendations(ev, pick, displayRecs),
    liveProb: predictionAllowed && canComputePrediction(ev, en) ? computeLiveProb(ev, en) : null,
    stats: [],
    incidents: [],
    table: null,
    tennis: buildTennisBlock(ev, en),
    lineups: { home: null, away: null },
    leaders: null,
    leaderChecks: [],
    losses: null,
    matrix: m?.matrix ? m.matrix.slice(0, 6).map((r) => r.slice(0, 6)) : null,
    probs,
    noVigProbs,
    colors: ev.colors ?? { home: kitForTeam(ev.home, ev.cat) ?? teamPalette(ev.home, false), away: kitForTeam(ev.away, ev.cat) ?? teamPalette(ev.away, true) },
  };
}

const RECENT_NOTE = "Расчёт по последним матчам: сезонный протокол недоступен";
const countLabel = (n: number) => `последние ${n} ${n % 10 === 1 && n !== 11 ? "матч" : n >= 2 && n <= 4 ? "матча" : "матчей"}`;

/** Составы, лидеры и потери. Сначала официальные источники, затем вывод по протоколам последних матчей. */
/**
 * Рыночные цены Transfermarkt рядом с игроками футбольных составов.
 * Цены резолвятся на сервере по датированному CC0-снимку (см. playerValues.ts)
 * и ложатся готовой строкой на Player.value — клиентский бандл не тянет датасет.
 * Без снимка (generatedAt=null) или вне футбола — ничего не добавляем.
 */
export function attachLineupValues(ev: { cat: Cat; home: string; away: string }, d: Detail) {
  if (ev.cat !== "football" || !TM_VALUES_UPDATED || !d.lineups) return;
  for (const [side, team] of [["home", ev.home], ["away", ev.away]] as const) {
    const lu = d.lineups[side];
    if (!lu) continue;
    const players = [...lu.units.flatMap((u) => u.rows.flat()), ...lu.bench];
    for (const player of players) {
      // Живая цена из payload состава свежее снимка и покрывает клубы вне него;
      // снимок Transfermarkt остаётся запасным вариантом.
      const label = formatEurValue(player.valueEur && player.valueEur > 0 ? player.valueEur : findPlayerValue(team, player.name));
      if (label) player.value = label;
    }
  }
}

async function squadBlocks(ev: EvFull, en: Enrich | null, d: Detail) {
  const cat = ev.cat;
  const [hg, ag] = [en?.home ?? [], en?.away ?? []];

  if (cat === "tennis") {
    const quits = (name: string, games: Game[]): Injury[] =>
      games
        .filter((g) => g.ret && ev.ts - g.ts < 60 * DAY)
        .slice(0, 3)
        .map((g) => ({
          name,
          flag: null,
          nat: null,
          photo: null,
          pos: null,
          reason: `Не доиграл матч ${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit" }).format(g.ts)} против ${g.opp}`,
          unsure: true,
          predicted: true,
        }));
    d.losses = {
      home: quits(ev.home, hg),
      away: quits(ev.away, ag),
      official: false,
      games: Math.min(10, Math.max(hg.length, ag.length)),
      judged: { home: hg.length > 0, away: ag.length > 0 },
      checks: [{ name: "Flashscore · снятия в последних матчах", status: hg.length + ag.length ? "ok" : "empty" }],
    };
    return;
  }

  if (ev.kind === "esport") {
    const checks: SourceCheck[] = [];
    const some = (r: { length: number }[]) => r.some((x) => x.length > 0);
    const pair = [ev.home, ev.away];
    const wiki =
      (ev.game === "lol" ? await check(checks, "Leaguepedia · составы", () => lolRosters(pair), some) : null) ??
      (await check(checks, "Liquipedia · составы", () => wikiRosters(ev.game, pair), some)) ?? [[], []];
    const dota = ev.game === "dota2" ? await Promise.all([ev.home, ev.away].map((n) => check(checks, "OpenDota · составы и победы", () => dotaRoster(n), (r) => r.length > 0))) : [null, null];
    const joined = joinChecks(checks);
    d.leaderChecks = joined;
    const top = (r: (typeof dota)[number]): Leader[] =>
      [...(r ?? [])]
        .sort((x, y) => y.wins / y.games - x.wins / x.games)
        .slice(0, 3)
        .map((p) => ({ name: p.name, photo: null, flag: null, sub: `карт за команду ${p.games}`, value: Math.round((p.wins / p.games) * 100), text: `${Math.round((p.wins / p.games) * 100)}% побед` }));
    if (dota[0] || dota[1]) d.leaders = { home: top(dota[0]), away: top(dota[1]), label: "Доля побед в составе команды", source: { name: "OpenDota", status: "ok" } };
    const five = (i: number): Lineup | null => {
      const players = wiki[i]?.length
        ? wiki[i].map((p): Player => ({ id: p.id, name: p.name, number: null, flag: countryFlagUrl(p.flag), nat: null, photo: null, role: p.role, rating: null, freq: p.role ?? undefined }))
        : (dota[i] ?? []).map((p): Player => ({ id: p.id, name: p.name, number: null, flag: null, nat: null, photo: null, role: null, rating: null, freq: `${p.games} карт` }));
      if (!players.length) return null;
      return {
        formation: null,
        units: [{ name: "Действующий состав", rows: [players.slice(0, 3), players.slice(3)].filter((x) => x.length) }],
        bench: [],
        confirmed: false,
        source: { name: wiki[i]?.length ? (ev.game === "lol" ? "Leaguepedia" : "Liquipedia") : "OpenDota", status: "ok", note: `Действующий состав команды, не заявка на этот матч${players.length < 5 ? ". Список у источника неполный" : ""}` },
      };
    };
    d.lineups = { home: five(0), away: five(1), checks: joined };
    attachLineupValues(ev, d);
    return;
  }

  const lc: SourceCheck[] = [];
  const jc: SourceCheck[] = en?.injuryChecks ? [...en.injuryChecks] : [];
  const pc: SourceCheck[] = [];
  const known = en?.injuries && filled(en.injuries) && [...en.injuries.home, ...en.injuries.away].some((i) => !i.predicted) ? en.injuries : null;
  const season = isKhl(ev) ? "KHL.ru" : isNhl(ev) ? "NHL.com API" : isNba(ev) || espnSlugFor(ev) ? "ESPN · сезон" : null;

  const [official, squads, off, direct] = await Promise.all([
    check(lc, "Flashscore · заявка матча", () => fetchLineups(ev), (r) => Boolean(r.home || r.away)),
    loadSquads(ev, hg, ag, cat === "volleyball" ? 2 : undefined).catch(() => null),
    season ? check(pc, season, () => (isNba(ev) ? nbaSeasonLeaders(ev) : officialLeaders(ev)), (r) => r.home.length + r.away.length > 0) : null,
    // Для второстепенных лиг фоновый расчёт травмы не спрашивал: спрашиваем при открытии матча
    known || jc.some((c) => c.name === "Flashscore") ? null : check(jc, "Flashscore", () => fetchInjuries(ev), filled),
  ]);
  const sq = squads ?? { home: { games: [], checks: [] }, away: { games: [], checks: [] } };
  const protocol = joinChecks(sq.home.checks, sq.away.checks);

  // Потери
  const listed = known ?? direct ?? (ev.state === "pre" ? await backupInjuries(ev, jc) : null);
  const guess = { home: predictLosses(sq.home, cat), away: predictLosses(sq.away, cat) };
  const losses = listed ?? (cat === "basketball" && en?.impact && en.injuries ? en.injuries : guess);
  d.losses = {
    home: losses.home,
    away: losses.away,
    official: Boolean(listed),
    games: Math.max(sq.home.games.length, sq.away.games.length),
    judged: { home: canJudge(sq.home), away: canJudge(sq.away) },
    checks: joinChecks(jc, protocol),
  };

  // Состав
  const five = { home: official?.home ?? null, away: official?.away ?? null };
  if (isNba(ev) && ev.state === "pre" && ev.ts - Date.now() < 20 * HOUR && !(five.home?.confirmed && five.away?.confirmed)) {
    const roto = await check(lc, "Rotowire", async () => ({ home: await rosterFive(ev.ref!.hs, ev.ref!.as, ev.ts, sq.home), away: await rosterFive(ev.ref!.as, ev.ref!.hs, ev.ts, sq.away) }), (r) => Boolean(r.home || r.away));
    five.home ??= roto?.home ?? null;
    five.away ??= roto?.away ?? null;
  }
  if (isNhl(ev) && ev.state === "pre" && !(five.home && five.away)) {
    const dfo = await check(lc, "DailyFaceoff", async () => ({ home: (await dailyFaceoffTeam(ev.ref!.hs))?.lineup ?? null, away: (await dailyFaceoffTeam(ev.ref!.as))?.lineup ?? null }), (r) => Boolean(r.home || r.away));
    five.home ??= dfo?.home ?? null;
    five.away ??= dfo?.away ?? null;
  }
  lc.push(...protocol);
  for (const side of ["home", "away"] as const) five[side] ??= predictLineup(sq[side], cat, losses[side]);
  if (isKhl(ev) && !(five.home && five.away)) {
    const khl = await check(lc, "KHL.ru", async () => ({ home: await khlFallbackLineup(ev.home, ev.ref!.hs), away: await khlFallbackLineup(ev.away, ev.ref!.as) }), (r) => Boolean(r.home || r.away));
    five.home ??= khl?.home ?? null;
    five.away ??= khl?.away ?? null;
  }
  // Сайты, закрытые для нас целиком, закрыты и для составов со статистикой
  const shut = jc.filter((c) => c.status === "403" || c.status === "rate");
  d.lineups = { ...five, checks: joinChecks(lc, five.home || five.away ? [] : shut) };
  attachLineupValues(ev, d);

  // Лидеры. ESPN даёт сезонную статистику, а протоколы — фото того же
  // игрока. Не отдаём официальный список с пустыми аватарками, если фото
  // уже есть в одной из этих заявок; повторы одного игрока убираем везде.
  const recent = { home: recentLeaders(sq.home, cat), away: recentLeaders(sq.away, cat) };
  const protocolCandidates = (side: "home" | "away") =>
    sq[side].games.flatMap((game) =>
      game.side.players.map((p) => ({
        name: p.n,
        photo: photoUrl(p.ph),
        flag: countryFlagUrl(p.nat),
        number: p.num ?? null,
        role: p.role ?? null,
      })),
    );
  const cleanLeaders = (list: Leader[], side: "home" | "away") =>
    fillLeaderPhotos(uniqueLeaders(list), [
      ...recent[side].list,
      ...protocolCandidates(side),
      ...lineupPhotoCandidates(five[side]),
    ]);
  // Если сезонный источник вернул только одного игрока, не выбрасываем
  // остальные два места: добираем их из протоколов, сохраняя сезонный порядок.
  const completeLeaders = (official: Leader[], fallback: Leader[], side: "home" | "away") =>
    cleanLeaders(uniqueLeaders([...official, ...fallback], 3, official.length > 0 && fallback.length > 0), side);
  d.leaderChecks = joinChecks(pc, protocol, off || recent.home.list.length || recent.away.list.length ? [] : shut);
  if (off) {
    const supplemented = (off.home.length < 3 && recent.home.list.length > 0) || (off.away.length < 3 && recent.away.list.length > 0);
    d.leaders = {
      ...off,
      home: completeLeaders(off.home, recent.home.list, "home"),
      away: completeLeaders(off.away, recent.away.list, "away"),
      source: supplemented
        ? { ...off.source, note: [off.source.note, "Топ-3 дополнен протоколами последних матчей"].filter(Boolean).join(" · ") }
        : off.source,
    };
  } else if (recent.home.list.length || recent.away.list.length) {
    const n = Math.max(recent.home.games, recent.away.games);
    d.leaders = {
      home: cleanLeaders(recent.home.list, "home"),
      away: cleanLeaders(recent.away.list, "away"),
      label: `${cat === "basketball" ? "Очки за игру" : "Голы + передачи"} · ${countLabel(n)}`,
      source: { name: protocol.find((c) => c.status === "ok")?.name ?? "Протоколы матчей", status: "fallback", note: RECENT_NOTE },
    };
  }
}

/**
 * Рынки угловых для карточки события: линии букмекеров из API-Football и наша оценка
 * по статистике угловых уже сыгранных матчей. Считаем только для матчей больших лиг
 * (prio ≥ 66) — у бесплатного тарифа API-Football всего 100 запросов в день.
 */
async function buildCorners(ev: EvFull, now: number, en: Enrich | null): Promise<SpecialsView | null> {
  if (ev.cat !== "football" || ev.prio < 66) return null;
  const statsOf = (key: string) => S.detail.get(key)?.stats ?? null;
  const events = [...S.events.values()];
  const missing: string[] = [];
  const avg0 = { home: null as number | null, away: null as number | null, n: 0 };
  const form = en?.apiMatches as { home: ApiMatch[]; away: ApiMatch[] } | null | undefined;

  // ---- угловые: таблица угловых лиги, затем матчи команд из источника, затем свой кэш
  let home = teamCorners(ev.home, cornerRecordsFor(ev.home, events, statsOf, now));
  let away = teamCorners(ev.away, cornerRecordsFor(ev.away, events, statsOf, now));
  // Матчи из второго источника несут угловые каждого матча — это точнее нашего кэша
  const fromMatches = (list: ApiMatch[] | undefined, name: string): TeamCorners | null => {
    // Угловые отдельных матчей источника бывают неправдоподобны (встречались 12:0 и 8:1),
    // поэтому берём только те матчи, где число угловых похоже на настоящее.
    const withC = (list ?? []).filter((m) => m.corners && plausibleCorners(m.corners.h, m.corners.a));
    if (withC.length < 5) return null;
    if (!withC.length) return null;
    const ours = (m: ApiMatch) => (norm(m.homeName) === norm(name) ? [m.corners!.h, m.corners!.a] : [m.corners!.a, m.corners!.h]);
    const f = withC.map((m) => ours(m)[0]);
    const a = withC.map((m) => ours(m)[1]);
    return {
      name,
      forAvg: Math.round((f.reduce((s, x) => s + x, 0) / f.length) * 100) / 100,
      againstAvg: Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 100) / 100,
      n: withC.length,
    };
  };
  home = fromMatches(form?.home, ev.home) ?? home;
  away = fromMatches(form?.away, ev.away) ?? away;
  let exp = cornersExpectation(home, away);
  let halfExp: ReturnType<typeof halfTimeExpectation> = null;
  let lines: SpecialLine[] = [];
  // Карточки добавляются позже, после расчёта их модели, поэтому сохраняем
  // их отдельно из сырого ответа API.
  let cardBook: SpecialLine[] = [];
  let source: SourceTag | null = null;
  let fixtureId: number | null = null;
  let note = "";

  try {
    const r = await fetchCornersOdds(ev);
    source = r.source;
    fixtureId = r.fixtureId;
    note = r.note;
    const table = r.leagueId ? await cornerTable(r.leagueId) : [];
    const hr = findCornerRow(table, ev.home, ev.ref?.hs);
    const ar = findCornerRow(table, ev.away, ev.ref?.as);
    if (hr) home = { name: ev.home, forAvg: hr.forAvg, againstAvg: hr.againstAvg, n: hr.played };
    if (ar) away = { name: ev.away, forAvg: ar.forAvg, againstAvg: ar.againstAvg, n: ar.played };
    if (hr || ar) exp = cornersExpectation(home, away);
    halfExp = halfTimeExpectation(hr?.forAvgHalf ?? null, hr?.againstAvgHalf ?? null, ar?.forAvgHalf ?? null, ar?.againstAvgHalf ?? null, Math.min(home.n, away.n));
    const book = parseBookOdds(r.raw);
    // Угловые оцениваем по угловым, карточки — по карточкам, «обе забьют» — по модели
    const cornersLines = book.lines.filter((l) => /углов/i.test(l.label));
    const cardLines = book.lines.filter((l) => /карточ/i.test(l.label));
    cardBook = cardLines;
    const bttsLines = book.lines.filter((l) => /обе забьют/i.test(l.label));
    const bttsModel = en ? statModel(ev.cat, en, ev.bo, ev.surface, S.model.learned, ev.ts) : null;
    lines = [
      ...gradeCornersLines(cornersLines, exp).map((l) => (l.label.includes("1-го тайма") && halfExp ? gradeCornersLines([l], halfExp)[0] : l)),
      ...gradeBttsLines(bttsLines, bttsModel?.bttsYes ?? null, bttsModel?.n ?? 0),
    ];
    if (!cornersLines.length) missing.push(note || "рынок угловых недоступен");
    if (!cardLines.length) missing.push("рынок карточек недоступен: букмекер не дал линию на карточки");
  } catch (e) {
    log(`спецрынки ${ev.home} — ${ev.away}: ${String(e).slice(0, 120)}`);
    missing.push("рынок угловых недоступен: источник не ответил");
  }

  // ---- карточки: свои средние по матчам команд и по уже собранной статистике матчей
  const cardFrom = (list: ApiMatch[] | undefined, name: string) => {
    const withC = (list ?? []).filter((m) => m.cards && m.cards.h > 0 && m.cards.a > 0 && m.cards.h <= 12 && m.cards.a <= 12);
    if (withC.length < 5) return null;
    const ours = (m: ApiMatch) => (norm(m.homeName) === norm(name) ? [m.cards!.h, m.cards!.a] : [m.cards!.a, m.cards!.h]);
    return {
      name,
      forAvg: Math.round((withC.reduce((s, m) => s + ours(m)[0], 0) / withC.length) * 100) / 100,
      againstAvg: Math.round((withC.reduce((s, m) => s + ours(m)[1], 0) / withC.length) * 100) / 100,
      n: withC.length,
    };
  };
  const cardRe = /карточ|card/i;
  let chome: SimpleAvg = cardFrom(form?.home, ev.home) ?? statAverages(ev.home, events, statsOf, cardRe, now);
  let caway: SimpleAvg = cardFrom(form?.away, ev.away) ?? statAverages(ev.away, events, statsOf, cardRe, now);
  const cardExp = simpleExpectation(chome, caway);
  if (cardExp) lines = [...lines, ...gradeCornersLines(cardBook, cardExp)];
  else if (cardBook.length) lines = [...lines, ...cardBook];

  // ---- фолы: линии букмекера на фолы в источнике нет, поэтому считаем своей моделью
  const foulRe = /фол|foul/i;
  const fhome = statAverages(ev.home, events, statsOf, foulRe, now);
  const faway = statAverages(ev.away, events, statsOf, foulRe, now);
  const foulExp = simpleExpectation(fhome, faway);
  if (foulExp) lines = [...lines, ...modelTotalLines("Фолы · наша линия", foulExp)];
  else missing.push("рынок фолов недоступен: нет ни линии букмекера, ни нашей статистики по фолам");

  // ---- индивидуальные тоталы угловых и общий тотал угловых своей моделью
  if (exp) {
    lines = [...lines, ...individualCornerLines(exp)];
    if (!lines.some((l) => /углов/i.test(l.label) && l.odds != null)) lines = [...lines, ...modelTotalLines("Тотал угловых · наша линия", exp)];
  }
  if (!lines.some((l) => /обе забьют/i.test(l.label))) missing.push("рынок «обе забьют» недоступен: букмекер не дал линию");

  const est = exp ? `угловые: хозяева ${exp.h}, гости ${exp.a}, всего ${exp.total}` : null;
  const cardEst = cardExp ? `карточки: хозяева ${cardExp.h}, гости ${cardExp.a}, всего ${cardExp.total}` : null;
  return {
    at: now,
    source,
    fixtureId,
    lines,
    avg: { home: home.forAvg, away: away.forAvg, n: Math.min(home.n, away.n) },
    cards: { home: chome.forAvg, away: caway.forAvg, n: Math.min(chome.n, caway.n) },
    missing,
    note: [note, est, cardEst].filter(Boolean).join("; "),
  };
}

/**
 * Special markets for hockey and basketball from our own match statistics:
 * bookmaker lines for these markets are not available in our sources, so —
 * exactly like football fouls — we publish model totals (over/under) with a
 * fair model coefficient and no handicaps.
 */
function buildOtherSpecials(ev: EvFull, now: number): SpecialsView | null {
  if (ev.cat !== "hockey" && ev.cat !== "basketball") return null;
  const statsOf = (key: string) => S.detail.get(key)?.stats ?? null;
  const events = [...S.events.values()];
  const markets: { label: string; re: RegExp }[] =
    ev.cat === "hockey"
      ? [
          { label: "Броски по воротам", re: /броса|брос|shots?|удары по воротам|ударов по воротам/i },
          { label: "Штрафные минуты", re: /штраф|penalt/i },
        ]
      : [
          { label: "Фолы", re: /фол|foul/i },
          { label: "Трёхочковые", re: /трёх|трех|3-очк|three/i },
          { label: "Потери", re: /потер|turnover/i },
        ];
  const lines: SpecialLine[] = [];
  const notes: string[] = [];
  for (const m of markets) {
    const homeAvg = statAverages(ev.home, events, statsOf, m.re, now, 200, ev.cat);
    const awayAvg = statAverages(ev.away, events, statsOf, m.re, now, 200, ev.cat);
    const exp = simpleExpectation(homeAvg, awayAvg);
    if (!exp) continue;
    lines.push(...modelTotalLines(`${m.label} · наша линия`, exp));
    notes.push(`${m.label.toLowerCase()}: хозяева ${exp.h}, гости ${exp.a}, всего ${exp.total}`);
  }
  if (!lines.length) return null;
  return {
    at: now,
    source: null,
    fixtureId: null,
    lines,
    avg: { home: null, away: null, n: 0 },
    cards: { home: null, away: null, n: 0 },
    missing: [],
    note: notes.join("; "),
  };
}

/** Local archive fallback for events that have no primary ref and no SportScore selector. */
function buildArchiveOnlyEnrich(ev: EvFull): Enrich {
  const archived = archiveEventForm([...S.events.values()], ev);
  return {
    at: Date.now(),
    home: archived.home,
    away: archived.away,
    h2h: archived.h2h,
    odds: null,
    injuries: null,
    injurySource: { name: ev.source, status: "no_data" },
    formChecks: [{ name: "Архив событий сайта", status: archived.found ? "ok" : "empty" }],
  };
}

function loadDetail(ev: EvFull): Promise<Detail | null> {
  const run = S.detailJobs.get(ev.key);
  if (run) return run;
  const job = (async () => {
    const now = Date.now();
    const predictionAllowed = bLeaguePredictionAllowed(ev);
    const cachedEnrich = S.enrich.get(ev.key) ?? null;
    let en = cachedEnrich;
    const sportScoreSupported = Boolean(sportScoreEventSport(ev));
    const sportScoreLiveFallback = sportScoreSupported && (ev.state === "pre" || ev.state === "in") && Boolean(ev.sportScoreId || ev.sportScoreSlug);
    const sportScoreOddsRefresh = sportScoreOddsRefreshDue(ev, cachedEnrich);
    const sportScoreStateRefresh = sportScoreStateRefreshDue(ev);
    const esportsArchiveFallback = ev.kind === "esport";
    const needsCombinedRefresh = Boolean(cachedEnrich) && !cachedEnrich?.formChecks?.some((check) => check.name === "Архив событий сайта");
    const canBuildEnrich =
      (predictionAllowed || sportScoreOddsRefresh || sportScoreStateRefresh) &&
      (!isSportScoreOnly(ev) || ev.state !== "post" || sportScoreOddsRefresh) &&
      (ev.ref ||
        sportScoreLiveFallback ||
        esportsArchiveFallback ||
        (ev.cat === "tennis" && hasMovioddsApi()) ||
        (sportScoreSupported && (sportScoreOddsRefresh || sportScoreStateRefresh)));
    if (canBuildEnrich && (!en || needsCombinedRefresh || sportScoreOddsRefresh || sportScoreStateRefresh)) {
      const refreshed = await buildEnrich(ev).catch(() => null);
      if (refreshed) {
        en = refreshed;
        S.enrich.set(ev.key, en);
        // The combined fallback may have reconciled a SportScore-owned state.
        // Use that new object for the detail/prediction pass, not the stale
        // pre-match object captured when this job started.
        ev = S.events.get(ev.key) ?? ev;
        // A cache-format refresh is display-only. Only a previously missing
        // enrichment follows the normal prediction creation path.
        if (!cachedEnrich) await applyPick(ev, en);
      } else if (!cachedEnrich) en = null;
    } else if (ev.kind === "sport" && !isSportScoreOnly(ev) && !ev.ref && !sportScoreLiveFallback && (!en || needsCombinedRefresh)) {
      en = buildArchiveOnlyEnrich(ev);
      S.enrich.set(ev.key, en);
      S.dirty.add(ev.key);
    }
    const d = baseDetail(ev, en, true);
    if (ev.ref) {
      const played = ev.state === "in" || ev.state === "post";
      let tableSource = "Flashscore Standings";
      const table = async () => {
        if (ev.cat === "tennis") return [];
        const t = await tableRowsFor(ev).catch(() => null);
        if (!t) return [];
        tableSource = t.source;
        return t.rows;
      };
      const [rows, stats, inc, colors] = await Promise.all([
        ev.cat === "tennis" ? [] : check((d.tableChecks = []), "Flashscore · таблица турнира", table, (r) => r.length > 1).then((r) => r ?? []),
        played ? fetchStats(ev).catch(() => []) : Promise.resolve([]),
        played && (ev.cat === "football" || ev.cat === "hockey") ? fetchIncidents(ev).catch(() => []) : Promise.resolve([]),
        resolveTeamColors(ev).catch(() => d.colors),
        squadBlocks(ev, en, d).catch((e) => log(`составы ${ev.home}:`, String(e).slice(0, 120))),
      ]);
      // Угловые: линии букмекеров и наша оценка по статистике — сохраняются вместе
      // с карточкой, то есть попадают в event_snapshots.
      d.corners = ev.cat === "football" ? await buildCorners(ev, now, en).catch(() => null) : buildOtherSpecials(ev, now);
      d.colors = colors;
      ev.colors = colors;
      if (rows.length > 1) {
        d.table = {
          rows,
          homeId: ev.ref.h,
          awayId: ev.ref.a,
          source: { name: isKhl(ev) ? "KHL.ru · Flashscore" : tableSource, status: "ok" },
        };
      }
      d.stats = stats;
      d.incidents = inc;
    } else await squadBlocks(ev, en, d).catch(() => {});
    if (sportScoreEventSport(ev) && (ev.state === "in" || ev.state === "post") && (!d.stats.length || !d.incidents.length)) {
      const sportScoreDetail = await fetchCombinedSportScoreFallback(ev, {
        homeForm: false,
        awayForm: false,
        h2h: false,
        // API-only tennis can be aligned by its event day. The fallback's
        // context guard excludes events without ref/selector/API-only context.
        search: ev.cat === "tennis" && !ev.ref && !ev.sportScoreId && !ev.sportScoreSlug,
        detail: true,
      }).catch(() => null);
      if (sportScoreDetail) {
        if (!d.stats.length && sportScoreDetail.stats.length) {
          d.stats = sportScoreDetail.stats;
          d.statsSource = { name: "SportScore", status: "fallback", note: "SportScore · протокол матча" };
        }
        if (!d.incidents.length && sportScoreDetail.incidents.length) d.incidents = sportScoreDetail.incidents;
      }
    }
    d.at = Date.now();
    S.detail.set(ev.key, d);
    S.dirty.add(ev.key);
    return d;
  })().finally(() => S.detailJobs.delete(ev.key));
  S.detailJobs.set(ev.key, job);
  return job;
}

/** Current in-memory alias, without booting the engine or triggering a refresh. */
export function currentEventAlias(key: string): string | undefined {
  return S.esportsAliases?.get(key);
}

export async function getMatch(key: string, wait: number): Promise<{ ev: Ev; detail: Detail; ready: boolean } | null> {
  await boot();
  reconcileEsportsEvents();
  const requestedKey = key;
  key = S.esportsAliases.get(key) ?? key;
  let ev = S.events.get(key);
  if (!ev && hasDb) {
    // The canonical key may not have been restored yet. Try the requested
    // legacy key as a fallback, then reconcile so the alias can be resolved.
    const candidates = key === requestedKey ? [key] : [key, requestedKey];
    for (const candidate of candidates) {
      const dbRow = (await db.select().from(eventsCache).where(eq(eventsCache.key, candidate)).limit(1).catch(() => []))[0];
      if (!dbRow) continue;
      const loaded = sanitizeEv(dbRow.payload as EvFull);
      S.events.set(candidate, loaded);
      const en = sanitizeEnrich(dbRow.enrich as Enrich | null);
      if (en) S.enrich.set(candidate, en);
      key = candidate;
      reconcileEsportsEvents();
      const resolvedKey = S.esportsAliases.get(key) ?? key;
      const resolvedEvent = S.events.get(resolvedKey);
      if (resolvedEvent) {
        key = resolvedKey;
        ev = resolvedEvent;
      } else {
        key = candidate;
        ev = loaded;
      }
      break;
    }
  }
  if (!ev) return null;

  const resultDue = ev.cat === "tennis" && ev.ltaId != null && ev.state === "pre" && Date.now() - ev.ts > 15 * 60_000;
  if (ev.state === "in" || resultDue) {
    // Страница матча сама подтягивает свежий счёт: иначе холодный экземпляр
    // показывает состояние из БД, которое мог не обновить фоновый проход.
    await Promise.race([refreshLive().catch(() => {}), sleep(8_000)]);
    ev = S.events.get(key) ?? ev;
  }
  if (ev.cat === "tennis" && ev.ltaId != null && (ev.state === "in" || resultDue)) {
    // A detail read can confirm a final even after the match left /matches?status=live.
    await reconcileLiveTennis(ev.key).catch(() => {});
    ev = S.events.get(key) ?? ev;
  }

  const cachedEn = S.enrich.get(key);
  if (cachedEn) await retryFootballForm(ev, cachedEn).catch(() => cachedEn);

  let d = S.detail.get(key) ?? null;
  let ready = fresh(ev, d ?? undefined);
  if (!ready) {
    const sportScoreRefresh = sportScoreOddsRefreshDue(ev, S.enrich.get(key));
    const job = loadDetail(ev).catch(() => null);
    const waitMs = d ? (sportScoreRefresh ? Math.min(wait, 5_000) : Math.min(wait, 350)) : wait;
    const got = await Promise.race([job, sleep(waitMs).then(() => null)]);
    if (got) [d, ready] = [got, true];
  }
  const cur = S.events.get(key) ?? ev;
  const en = sanitizeEnrich(d?.enrich ?? S.enrich.get(key) ?? null);
  const safeBase = baseDetail(cur, en, true);
  const predictionAllowed = bLeaguePredictionAllowed(cur);
  const outDetail: Detail = d
    ? {
        ...safeBase,
        ...d,
        enrich: en,
        rest: d.rest ?? safeBase.rest,
        // Прогноз мог обновиться позже карточки: шансы и рынки берём из действующего
        probs: predictionAllowed ? (safeBase.probs ?? d.probs) : null,
        recommendations: predictionAllowed ? (safeBase.recommendations.length ? safeBase.recommendations : (d.recommendations ?? [])) : [],
        stats: Array.isArray(d.stats) ? d.stats : [],
        incidents: Array.isArray(d.incidents) ? d.incidents : [],
        lineups: {
          home: d.lineups?.home ?? null,
          away: d.lineups?.away ?? null,
          checks: d.lineups?.checks,
        },
        colors: d.colors ?? safeBase.colors,
        liveProb: predictionAllowed && canComputePrediction(cur, en) ? computeLiveProb(cur, en) : null,
      }
    : safeBase;

  // Цены Transfermarkt доклеиваем и к деталям из кэша движка: такой объект мог
  // быть собран до появления снимка цен, и без этого игрокам не хватало бы поля value.
  attachLineupValues(cur, outDetail);

  return { ev: view(cur, true), detail: outDetail, ready };
}

// ---------- Выдача снапшота ----------

function calcClv(row?: Row): number | null {
  // odds обновляется до старта матча, то есть к началу это и есть линия закрытия; firstOdds — кф первой публикации
  const first = row?.pick.firstOdds;
  if (!row?.odds || row.odds <= 1 || !first || row.retro) return null;
  return Math.round((first / row.odds - 1) * 10000) / 10000;
}

/** Подробности прогноза нужны только на странице матча: в общем списке они занимали больше половины объёма. */
function slim(p: PredView): PredView {
  const { recs: _r, factorDetails: _f, verdict: _v, superseded: _s, newsSig: _n, pRaw: _p, modelName: _m, modelVer: _mv, fixedAt: _a, firstOdds: _o, openOdds: _op, restShiftPp: _rs, winP: _w, ...rest } = p;
  return { ...rest, factors: [], why: "" };
}

// Матчи, чей прогноз снимаем с показа (ошибка до исправления правил): только
// они, остальные не трогаем. Исход в статистику по-прежнему честно считается.
const SUPPRESSED_PICKS: { home: string[]; away: string[] }[] = [
  { home: ["зайдель", "seidel"], away: ["ямадзаки", "yamazaki"] },
];
const isSuppressedPick = (ev: EvFull) =>
  SUPPRESSED_PICKS.some((s) => s.home.some((h) => norm(ev.home).startsWith(norm(h))) && s.away.some((a) => norm(ev.away).startsWith(norm(a))));

function view(e: EvFull, full = false): Ev {
  const { ref: _r, reg: _g, ltaId: _ltaId, sportScoreId: _ssId, sportScoreSlug: _ssSlug, sportScoreUrl: _ssUrl, oddspapiFixtureId: _opId, esportsMatchId: _esportsMatchId, ...rest } = e as EvFull & { ja?: string; jb?: string };
  delete rest.ja;
  delete rest.jb;
  // Как в merge(): счёт уже есть и старт прошёл — это лайв, даже если
  // экземпляр ещё не подтянул новое состояние из фида. Иначе карточка
  // показывает VS и «до матча» у матча, который уже идёт.
  if (rest.state === "pre" && rest.hs != null && rest.as != null && Date.now() > rest.ts + 5 * 60_000) {
    rest.state = "in";
    rest.status = rest.status || "Идёт";
  }
  if (rest.ranks) rest.ranks = { ...rest.ranks, img: undefined };
  const canonicalKey = e.kind === "esport" ? S.esportsAliases.get(e.key) ?? e.key : e.key;
  const p = S.preds.get(canonicalKey) ?? S.preds.get(e.key);
  const en = S.enrich.get(canonicalKey) ?? S.enrich.get(e.key);
  if (usesSportScoreEnrich(en)) {
    const note = "SportScore: дополнительные данные";
    rest.fallbackNote = rest.fallbackNote?.includes(note) ? rest.fallbackNote : [rest.fallbackNote, note].filter(Boolean).join("; ");
  }
  const predictionAllowed = bLeaguePredictionAllowed(e);
  const displayOdds = eventDisplayOdds(en);
  const b = displayOdds?.books?.[0] ?? (displayOdds?.ot?.[0] ? { ...displayOdds.ot[0], d: null } : null);
  const restObj = en
    ? (() => {
        const r = computeRest(e.ts, en.home, en.away, S.model.learned?.restWeight);
        return r.home.days != null || r.away.days != null ? { h: r.home.days, a: r.away.days } : null;
      })()
    : null;

  let predView: PredView | null = !predictionAllowed || isSuppressedPick(e)
    ? null
    : p
      ? ({ ...p.pick, status: p.status, retro: p.retro, clv: calcClv(p) } as PredView)
      : null;
  let noCalc = false;
  let noCalcNote: string | undefined;
  if (!predView && predictionAllowed && canComputePrediction(e, en) && !isSuppressedPick(e)) {
    const computed = en ? predict(e, en, S.model) : null;
    if (computed) {
      predView = {
        ...computed,
        status: e.state === "post" ? settle(e, computed) : "pending",
        retro: e.state === "post",
        clv: null,
      };
    } else if (en && e.state === "pre") {
      // Данные уже дотянуты, но прогноза построить нельзя: не обещаем
      // «расчёт готовится» бесконечно — карточка честно показывает причину.
      noCalc = true;
      const hasIndependentData = Boolean(
        en.home.length + en.away.length > 0 || en.rating || en.tennisRanks?.hRank || en.tennisRanks?.aRank,
      );
      if (!hasIndependentData && en.odds) {
        noCalcNote = "Коэффициенты загружены, но для прогноза не хватает независимой формы или рейтинга";
      } else if (hasIndependentData) {
        noCalcNote = "Данные загружены, но ни один рынок не прошёл отбор модели";
      }
    }
    // Чисто котировочной «предварительной» оценки больше нет: без независимых
    // данных (статистика/рейтинги) прогноза не показываем вообще.
  }
  if (!predictionAllowed) {
    noCalc = true;
    noCalcNote = "Прогноз скрыт по лимиту upcoming-матчей B.League";
  }
  if (!predView && predictionAllowed && (isSportScoreOnly(e) || usesSportScoreEnrich(en))) {
    noCalc = true;
    noCalcNote = isSportScoreOnly(e)
      ? "SportScore-only pilot: данные показаны, прогноз не создаётся"
      : "SportScore данные показаны как fallback; прогноз не пересчитывается";
  }

  // В списке матчей не храним весь архив superseded, но помечаем пересчитанные сегодня
  if (!full && predView?.superseded?.some((x) => mskDay(x.at) === mskDay(Date.now()))) predView.updatedToday = true;
  return {
    ...rest,
    homeValue: e.cat === "football" ? teamSquadValueLabel(e.home) : null,
    awayValue: e.cat === "football" ? teamSquadValueLabel(e.away) : null,
    ...(noCalc ? { noCalc: true } : {}),
    ...(noCalcNote ? { noCalcNote } : {}),
    // line is display metadata, not a prediction input. SportScore-only rows
    // may therefore be shown even when the model is intentionally suppressed.
    line: rest.line ?? (b ? { h: b.h, d: b.d, a: b.a, book: b.book } : null),
    rest: restObj,
    pred: predView && !full ? slim(predView) : predView,
  };
}

export { dayOf } from "./eventTiming";

const emptyCounts = (): Counts => ({ today: {}, tomorrow: {}, live: {}, past: {}, delayed: {} });
const ALL_CATS: Cat[] = ["football", "hockey", "basketball", "tennis", "volleyball", "esports"];


/** «Сенсация дня»: один сегодняшний прогноз, где модель сильнее всего расходится с линией.
 *  Только кф ≥ 1.9, шанс ≥ пола 65%, edge ≥ 3 п.п.;
 *  берём максимальный edge, при равенстве — больший EV. Нет такого — честно null. */
function pickSensational(events: Ev[], now: number): Ev | null {
  const cands = events.filter(
    (e) =>
      e.kind === "sport" &&
      e.state === "pre" &&
      !(e.cat === "hockey" && e.pred?.market === "total" && e.pred.sel === "under") &&
      dayOf(e, now) === "today" &&
      e.pred?.status === "pending" &&
      !e.pred.retro &&
      e.pred.odds != null &&
      e.pred.p >= CONFIG.pFallback &&
      e.pred.edge != null,
  );
  for (const minOdds of [1.9]) {
    const pool = cands.filter((e) => e.pred!.odds! >= minOdds && e.pred!.edge! >= 0.03);
    if (pool.length)
      return [...pool].sort((a, b) => b.pred!.edge! - a.pred!.edge! || (b.pred!.ev ?? 0) - (a.pred!.ev ?? 0))[0];
  }
  return null;
}

export async function getSnapshot(partial = false, force = false): Promise<Snapshot> {
  await boot();
  await pullChanges().catch((e) => log("подгрузка:", String(e).slice(0, 200)));
  // Свежезавершённые матчи считаем прямо здесь: разбор ошибок, банк и самообучение
  // должны появляться онлайн, а не ждать следующий фоновый проход.
  await settleAll().catch((e) => log("расчёт завершённых:", String(e).slice(0, 120)));
  reconcileEsportsEvents();
  // Смена МСК-дня в полночь обязана пересобрать снимок даже у свежего кэша:
  // дневные счётчики (банк «Сегодня», блок модели) считаются от mskDay(now)
  // и сбрасываются в 00:00 МСК без ручных действий.
  if (force || !S.snap || Date.now() - S.snap.at > 20_000 || mskDay(S.snap.at) !== mskDay(Date.now())) {
    const now = Date.now();
    const visibleEvents = [...S.events.values()].filter((event) => event.kind !== "esport" || !S.esportsAliases.has(event.key));
    const availableEvents = limitUpcomingBLeague(visibleEvents, now);
    const strictTomorrow = availableEvents.filter((e) => e.kind === "sport" && e.state === "pre" && mskDay(e.ts) - mskDay(now) === 1).length;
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

    for (const e of availableEvents) {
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

    S.snap = { at: now, full: { buildId: process.env.VERCEL_GIT_COMMIT_SHA ?? "dev", now, syncedAt: S.syncedAt, esportsAt: S.esportsAt, events, counts, quota, express: expressList(now), superExpress: superExpressList(now), stats: buildStats(now), sensational: pickSensational(events, now) } };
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

/** Для главной: текущий и следующий МСК-день; старые pending остаются выше новых. */
function expressList(now: number): Express[] {
  return sortExpressesForDisplay(activeExpresses(now).filter((x) => isCurrentOrTomorrowDayExpress(x, now)), now);
}

function superExpressList(now: number): Express[] {
  return sortExpressesForDisplay(activeSuperExpresses(now).filter((x) => isCurrentOrTomorrowDayExpress(x, now)), now);
}

function buildStats(now: number): StatsView {
  // Общий счёт ведём по главному прогнозу каждого матча, сделанному до старта. Отобранные ставки с перевесом — отдельной строкой
  // Fallback-пики по слабым данным (lowConf) — только показ: не счёт, не банк.
  const conf = canonicalPredictionRows().filter((r) => !r.pick.lowConf && rowPredictionAllowed(r));
  const pub = conf;
  const done = (r: Row) => r.status === "won" || r.status === "lost";
  const byTime = (a: Row, b: Row) => finishedAt(a) - finishedAt(b);
  const live = pub.filter((p) => !p.retro);
  const settled = live.filter(done).sort(byTime);
  const retro = pub.filter((p) => p.retro && done(p)).sort((a, b) => +a.commence - +b.commence);
  // Банк двигается по ВСЕМ завершённым событиям, включая посчитанные после
  // финиша (retro): раньше они выпадали из кривой, и банк «не менялся» после
  // таких матчей. Сводка won/lost/acc выше по-прежнему только по достартовым.
  const settledAll = [...live.filter(done), ...retro].sort(byTime);
  const wins = (r: Row[]) => r.filter((x) => x.status === "won").length;
  // Без линии букмекера поставить было негде, поэтому в расчёт по коэффициентам такие матчи не входят
  const profit = (r: Row) => (r.odds == null ? 0 : r.status === "lost" ? -STAKE : STAKE * (r.odds - 1));
  const valueRows = live.filter((r) => r.published && r.odds != null);
  const dayResult = (day: number): DayResult => {
    const rows = [...live, ...retro].filter((r) => done(r) && mskDay(finishedAt(r)) === day);
    const [won, lost] = [wins(rows), rows.filter((r) => r.status === "lost").length];
    return { won, lost, delta: (won - lost) * STAKE, pending: live.filter((r) => r.status === "pending" && mskDay(+r.commence) === day).length };
  };

  let bal = START_BANK;
  const curve = [bal, ...settledAll.map((r) => (bal += r.status === "won" ? STAKE : -STAKE))];
  const bankRow = (r: Row): BankRow => ({
    key: r.eventKey,
    home: r.home,
    away: r.away,
    homeLogo: S.events.get(r.eventKey)?.homeLogo ?? r.homeLogo,
    awayLogo: S.events.get(r.eventKey)?.awayLogo ?? r.awayLogo,
    label: r.pick.label,
    score: `${r.scoreHome}:${r.scoreAway}`,
    delta: r.status === "won" ? STAKE : -STAKE,
    at: finishedAt(r),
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
  const clvTodayVals = settledAll
    .filter((r) => mskDay(finishedAt(r)) === mskDay(now))
    .map(calcClv)
    .filter((v): v is number => v != null);
  const clvToday = clvTodayVals.length ? Math.round((clvTodayVals.reduce((a, b) => a + b, 0) / clvTodayVals.length) * 1000) / 10 : null;

  // Калибровка: обещанный шанс против фактической проходимости по бакетам
  const CAL: [string, number, number][] = [
    ["65–70%", 0.65, 0.7],
    ["70–75%", 0.7, 0.75],
    ["75–80%", 0.75, 0.8],
    ["80–85%", 0.8, 0.85],
    ["85%+", 0.85, 1.01],
  ];
  const calibration: CalibrationBucket[] = CAL.map(([range, lo, hi]) => {
    const sub = evalPool.filter((r) => r.probability >= lo && r.probability < hi);
    const w = wins(sub);
    const acc = sub.length ? Math.round((w / sub.length) * 100) : null;
    const promised = sub.length ? Math.round((sub.reduce((s, r) => s + r.probability, 0) / sub.length) * 100) : null;
    const verdict: CalibrationBucket["verdict"] =
      sub.length < 5 || acc == null || promised == null ? "few" : Math.abs(acc - promised) <= 5 ? "honest" : acc < promised ? "over" : "under";
    return { range, n: sub.length, won: w, acc, promised, verdict };
  });
  const edgeVals = valueRows.map((p) => p.pick.edge).filter((v): v is number => v != null);
  const evVals = valueRows.map((p) => p.pick.ev).filter((v): v is number => v != null);
  const avgEdge = edgeVals.length ? Math.round((edgeVals.reduce((a, b) => a + b, 0) / edgeVals.length) * 1000) / 10 : null;
  const avgEv = evVals.length ? Math.round((evVals.reduce((a, b) => a + b, 0) / evVals.length) * 1000) / 10 : null;

  const BUCKETS: [string, number, number][] = [
    ["до 1.20", 1, 1.2],
    ["1.20–1.30", 1.2, 1.3],
    ["1.30–1.45", 1.3, 1.45],
    ["1.45–1.60", 1.45, 1.6],
    ["1.60–1.80", 1.6, 1.8],
    ["от 1.80", 1.8, 99],
  ];
  const oddsBuckets: OddsBucketStat[] = BUCKETS.map(([range, lo, hi]) => {
    const sub = evalPool.filter((r) => (r.odds ?? 0) >= lo && (r.odds ?? 0) < hi);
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
      label: "Свежая команда",
      sub: "отдыхала на 1,2 дня дольше соперника или больше",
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

  // Достартовых завершённых мало (большинство анализируется в лайве/после
  // финиша — retro), поэтому при settled < 20 график строим по всем исходам:
  // иначе линия «висела» на 3–5 точках, хотя истории 700+ матчей.
  const chartRetro = settled.length < 20;
  const src = (chartRetro ? [...settled, ...retro].sort(byTime) : settled).slice(-39);
  const chart = src
    .map((r, i) => {
      // Скользящее окно из 10 матчей: на пяти линия прыгает от каждого результата
      const w = src.slice(Math.max(0, i - 9), i + 1);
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

  // Разбор ошибок — все промахи сразу после финиша, включая retro (раньше
  // retro-промахи показывались только когда не было ни одного обычного).
  const missSrc = [...settled, ...retro]
    .filter((r) => r.status === "lost")
    .reverse()
    .slice(0, 20);

  const misses = missSrc.map((r) => {
    const ev = S.events.get(r.eventKey);
    const en = S.enrich.get(r.eventKey);
    const rest = en ? computeRest(+r.commence, en.home, en.away, S.model.learned.restWeight) : null;
    const info = classifyMiss(r.cat as Cat, ev?.status ?? "", r.scoreHome ?? 0, r.scoreAway ?? 0, r.pick, rest, r.retro);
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

  const adj = [...S.adj].sort((a, b) => +b.createdAt - +a.createdAt).slice(0, 15);
  const m = S.model;
  const lw = m.learned ?? freshLearned();
  const plattEntries = Object.entries(m.platt);
  const impact: string[] = [
    `Веса подправлены по итогам ${lw.trainedCount} ${lw.trainedCount % 10 === 1 && lw.trainedCount % 100 !== 11 ? "матча" : "матчей"} · вес отдыха: ${(lw.restWeight * 100).toFixed(1).replace(".", ",")} п.п.`,
    `Отбор ставок: шанс ≥ ${Math.round(CONFIG.pMin * 100)}%, кф ≥ ${CONFIG.oddsMin.toFixed(2)}, edge ≥ +${Math.round(CONFIG.edgeMin * 100)}%, EV ≥ +${Math.round(CONFIG.evMin * 100)}%; либо p ≥ ${Math.round(CONFIG.pStrong * 100)}% и EV ≥ +${Math.round(CONFIG.evStrong * 100)}%`,
    plattEntries.length
      ? `Шансы откалиброваны по результатам: ${plattEntries.map(([k]) => CAT_RU[k.split(":")[0] as Cat]?.toLowerCase() ?? k).join(", ")}. Остальным нужно ${PLATT_MIN} завершённых матчей`
      : `Вес стат-модели: ${Math.round(m.statWeight * 100)}% · вес no-vig линии: ${Math.round((1 - m.statWeight) * 100)}%`,
  ];
  for (const a of adj.slice(0, 2)) impact.push(`${a.component}: ${a.oldValue} → ${a.newValue} (${a.reason})`);

  const lessons = [
    `Учёт дней отдыха (B2B штраф до −${(lw.restWeight * 130).toFixed(1).replace(".", ",")} п.п.): команды со вторым матчем за 36 часов получают автоматическое снижение ожидаемого темпа.`,
    `Статистика может отойти от линии букмекера не больше чем на ${Math.round((lw.sosGuard ?? 0.13) * 100)} п.п.: так слабые прошлые соперники не создают ложный перевес.`,
    `Адаптивные множители результативности: футбол ×${(lw.goalScaleByCat.football ?? 1).toFixed(2)}, хоккей ×${(lw.goalScaleByCat.hockey ?? 1).toFixed(2)}, баскетбол ×${(lw.goalScaleByCat.basketball ?? 1).toFixed(2)}.`,
    `После каждого матча, посчитанного до старта, веса его вида спорта сдвигаются на маленький шаг. Калибровка шансов включается с ${PLATT_MIN} завершённых матчей вида спорта.`,
    "Результаты по видам ставок меняют очерёдность отбора в экспрессы: где заходило реже обещанного, там приоритет ниже.",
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
      byOdds: Math.round(START_BANK + settledAll.reduce((s, r) => s + profit(r), 0)),
      curve: curve.slice(-400).filter((_, i, xs) => xs.length <= 120 || i % Math.ceil(xs.length / 120) === 0 || i === xs.length - 1),
      last: settledAll.slice(-8).reverse().map(bankRow),
      today: dayResult(mskDay(now)),
      yesterday: dayResult(mskDay(now) - 1),
    },
    value: { n: valueRows.filter(done).length, won: wins(valueRows), pending: valueRows.filter((r) => r.status === "pending").length },
    // Статистика показывает всю опубликованную историю, а не только текущий МСК-день.
    // activeExpresses по-прежнему скрывает устаревшие неподтверждённые карточки.
    express: expressStats(activeExpresses(), expressFactors()),
    superExpressStats: expressStats(activeSuperExpresses(), expressFactors()),
    metrics: { brier, logLoss, avgClv, clvToday, avgEdge, avgEv },
    calibration,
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
  // Общий проход может прерваться на внешнем источнике или расчёте старой
  // истории. Экспрессы нужно попытаться собрать отдельно, чтобы одна ошибка
  // не оставляла сегодняшние карточки без нового расчёта.
  let expressError: string | null = null;
  let expressDiagnostics: unknown = null;
  try {
    expressDiagnostics = await manageExpresses(true);
  } catch (e) {
    expressError = String(e).slice(0, 300);
    log("экспрессы cron:", expressError);
  }
  const snap = await getSnapshot(true);
  return {
    ok: true,
    syncedAt: snap.syncedAt,
    todayPreds: snap.quota.todayPreds,
    tomorrowPreds: snap.quota.tomorrowPreds,
    bank: snap.stats.bank.now,
    expressError,
    expressDiagnostics,
    expressIds: snap.express.map((x) => x.id),
    superExpressIds: snap.superExpress?.map((x) => x.id) ?? [],
  };
}
