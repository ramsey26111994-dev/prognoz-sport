#!/usr/bin/env node
/**
 * DRY-RUN ONLY: определяет upcoming pre-прогнозы для возможного пересчёта.
 * Не читает production БД напрямую, не пересчитывает модель и не меняет банк.
 *
 *   node scripts/plan-upcoming-recalculation.mjs \
 *     --input=upcoming-extract.json --now=2026-12-23T12:00:00Z
 *
 * Input: { predictions, events, expresses } или { predictions, events, todayExpressLegKeys }.
 * predictions — строки predictions; events — key/state/ts из events_cache;
 * expresses — objects с day и legs[key]; todayExpressLegKeys — уже scoped keys.
 * Без expresses/scoped keys dry-run падает fail-closed: нельзя угадать, какие
 * ноги принадлежат сегодняшним карточкам.
 * Scope: status=pending, retro=false, commence>now, текущий МСК-день,
 * event.state=pre. Защищаются только ноги expresses текущего МСК-дня;
 * неизвестный day защищается fail-closed и помечается в unscopedExpressKeys.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 86_400_000;
const MSK_OFFSET = 3 * 3_600_000;

const asDate = (value) => {
  if (value == null || value === "") return null;
  const result = value instanceof Date ? value : new Date(value);
  return Number.isNaN(+result) ? null : result;
};
const asNumber = (value) => {
  if (value == null || value === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};
const asBool = (value) => value === true || value === "true" || value === 1 || value === "1";
const keyOf = (row) => String(row?.event_key ?? row?.eventKey ?? row?.key ?? "");

export const mskDay = (value) => {
  const date = asDate(value);
  return date ? Math.floor((+date + MSK_OFFSET) / DAY) : null;
};

function eventMap(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.events) ? input.events : [];
  const result = new Map();
  for (const item of list) {
    const payload = item?.payload && typeof item.payload === "object" ? item.payload : item;
    const key = String(item?.key ?? item?.event_key ?? payload?.key ?? "");
    if (!key) continue;
    result.set(key, { state: payload?.state ?? item?.state ?? null, ts: asNumber(payload?.ts ?? item?.ts) });
  }
  return result;
}

function protectedExpressKeys(input, nowTs, protectAllExpresses = false) {
  const hasCards = Array.isArray(input?.expresses);
  const hasScopedKeys = Array.isArray(input?.todayExpressLegKeys);
  const hasLegacyKeys = Array.isArray(input?.expressLegKeys);
  if (input?.expresses != null && !hasCards) throw new Error("expresses должно быть массивом с day и legs");
  if (input?.todayExpressLegKeys != null && !hasScopedKeys) throw new Error("todayExpressLegKeys должно быть массивом ключей");
  if (input?.expressLegKeys != null && !hasLegacyKeys) throw new Error("expressLegKeys должно быть массивом ключей");
  if (!hasCards && !hasScopedKeys && !hasLegacyKeys) {
    throw new Error("нужны expresses с day/legs или scoped express keys; dry-run не выполняется без метаданных expresses");
  }
  const currentDay = mskDay(nowTs);
  const today = new Set();
  const unscoped = new Set();
  const add = (target, value) => {
    if (typeof value === "string" && value) target.add(value);
    else if (value && typeof value === "object" && typeof value.key === "string" && value.key) target.add(value.key);
  };
  const expresses = Array.isArray(input?.expresses) ? input.expresses : [];
  for (const item of expresses) {
    if (!item || !Array.isArray(item.legs)) throw new Error("каждая express должна содержать legs массив");
    const day = asNumber(item.day);
    // Неизвестный day нельзя безопасно отнести ни к сегодняшнему, ни к чужому:
    // защищаем fail-closed и отдельно показываем такие ключи в отчёте.
    const target = day == null ? unscoped : protectAllExpresses || day === currentDay ? today : null;
    if (target) for (const leg of item.legs) add(target, leg);
  }
  // Явно помеченный todayExpressLegKeys уже имеет нужный scope.
  for (const key of Array.isArray(input?.todayExpressLegKeys) ? input.todayExpressLegKeys : []) add(today, key);
  // Legacy expressLegKeys не несут day: защищаем консервативно, но помечаем,
  // что scope нужно уточнить, а не считаем их сегодняшними.
  for (const key of Array.isArray(input?.expressLegKeys) ? input.expressLegKeys : []) add(unscoped, key);
  return { today, unscoped };
}

/**
 * Возвращает только план ключей. Первая причина exclusion детерминирована;
 * express-leg проверяется до event state, поэтому защищённая нога не может
 * случайно попасть в candidates даже при неполном events_cache.
 */
export function selectUpcomingRecalculation(input, { now = Date.now(), targetDay = null, protectAllExpresses = false } = {}) {
  const nowDate = asDate(now);
  if (!nowDate) throw new Error("некорректный now");
  const nowTs = +nowDate;
  const targetDate = targetDay == null ? nowDate : asDate(`${targetDay}T12:00:00Z`);
  const targetMskDay = mskDay(targetDate);
  if (targetMskDay == null) throw new Error("некорректный targetDay");
  const predictions = Array.isArray(input) ? input : Array.isArray(input?.predictions) ? input.predictions : Array.isArray(input?.rows) ? input.rows : [];
  const events = eventMap(input?.events);
  const expressProtection = protectedExpressKeys(input, nowTs, protectAllExpresses);
  const expressKeys = new Set([...expressProtection.today, ...expressProtection.unscoped]);
  const exclusions = { notPending: 0, retro: 0, notUpcoming: 0, notToday: 0, expressLeg: 0, missingEvent: 0, notPre: 0 };
  const candidates = [];

  for (const row of predictions) {
    const key = keyOf(row);
    const commence = asDate(row?.commence);
    if (row?.status !== "pending") exclusions.notPending++;
    else if (asBool(row?.retro)) exclusions.retro++;
    else if (!commence || +commence <= nowTs) exclusions.notUpcoming++;
    else if (mskDay(commence) !== targetMskDay) exclusions.notToday++;
    else if (expressKeys.has(key)) exclusions.expressLeg++;
    else {
      const event = events.get(key);
      if (!event) exclusions.missingEvent++;
      else if (event.state !== "pre") exclusions.notPre++;
      else
        candidates.push({
          eventKey: key,
          commence: commence.toISOString(),
          market: row?.market ?? null,
          probability: asNumber(row?.probability),
          odds: asNumber(row?.odds),
          published: asBool(row?.published),
        });
    }
  }
  candidates.sort((a, b) => +new Date(a.commence) - +new Date(b.commence) || a.eventKey.localeCompare(b.eventKey));
  return {
    now: nowDate.toISOString(),
    scope: {
      status: "pending",
      eventState: "pre",
      retro: false,
      day: targetDay == null ? "current MSK day" : "requested MSK day",
      targetMskDay,
      expressLegs: protectAllExpresses ? "all express legs protected" : "current MSK day only; unknown days fail closed",
      bank: "untouched",
    },
    candidates,
    exclusions,
    protectedExpressKeys: [...expressKeys].sort(),
    todayExpressKeys: [...expressProtection.today].sort(),
    unscopedExpressKeys: [...expressProtection.unscoped].sort(),
  };
}

function parseArgs(argv) {
  const args = { input: null, out: null, now: null };
  for (const arg of argv) {
    const match = /^--(input|out|now)=(.*)$/.exec(arg);
    if (!match) throw new Error(`неизвестный аргумент: ${arg}`);
    args[match[1]] = match[2] || null;
  }
  if (!args.input) throw new Error("нужен --input=upcoming-extract.json");
  if (args.input && args.out && resolve(args.input) === resolve(args.out)) throw new Error("--out не может перезаписывать --input");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const input = JSON.parse(readFileSync(resolve(args.input), "utf8"));
  const plan = selectUpcomingRecalculation(input, { now: args.now ?? Date.now() });
  const text = `${JSON.stringify({ ...plan, generatedAt: new Date().toISOString(), dryRun: true }, null, 2)}\n`;
  if (args.out) {
    writeFileSync(resolve(args.out), text, "utf8");
    console.log(`Dry-run plan записан: ${args.out}`);
  } else process.stdout.write(text);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Dry-run не выполнен: ${error?.message ?? String(error)}`);
    process.exitCode = 1;
  });
}
