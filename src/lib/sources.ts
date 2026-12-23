import type { Cat, EvFull, Injury, SourceCheck } from "./types";
import { check, persisted, SourceError } from "./cache";
import { getJson, getRes, norm } from "./http";

/**
 * Запасные источники, закрытые защитой от ботов. Обращаемся к ним по-настоящему, но редко:
 * отказ запоминается на 6 часов. Откроются — данные пойдут в работу сами.
 */
const CLOSED = 6 * 3_600_000;
const SOFA: Partial<Record<Cat, string>> = { football: "football", hockey: "ice-hockey", basketball: "basketball", volleyball: "volleyball" };
const SOFA_API = "https://www.sofascore.com/api/v1/";

const sofaDay = (sport: string, ts: number) => {
  const date = new Date(ts).toISOString().slice(0, 10);
  // Один общий ключ на отказ: если сайт закрыт, он закрыт для всех матчей сразу
  return persisted("sofa-open", CLOSED, () => getJson<any>(`${SOFA_API}sport/${sport}/scheduled-events/${date}`, { retries: 0 }).then(() => true), CLOSED).then(() =>
    persisted(`sofa-day:${sport}:${date}`, 3 * 3_600_000, async () => {
      const d = await getJson<any>(`${SOFA_API}sport/${sport}/scheduled-events/${date}`, { retries: 0 });
      return (d.events ?? []).map((e: any) => ({ id: e.id, ts: e.startTimestamp * 1000, h: e.homeTeam?.slug ?? "", a: e.awayTeam?.slug ?? "" }));
    }),
  );
};

async function sofaMissing(ev: EvFull): Promise<{ home: Injury[]; away: Injury[] } | null> {
  const sport = SOFA[ev.cat];
  if (!sport || !ev.ref) return null;
  const like = (x: string, y: string) => !!x && !!y && (norm(x).includes(norm(y)) || norm(y).includes(norm(x)));
  const m = (await sofaDay(sport, ev.ts)).find((e: any) => Math.abs(e.ts - ev.ts) < 40 * 60_000 && (like(e.h, ev.ref!.hs) || like(e.a, ev.ref!.as)));
  if (!m) return null;
  const d = await persisted(`sofa-lineup:${m.id}`, 30 * 60_000, () => getJson<any>(`${SOFA_API}event/${m.id}/lineups`, { retries: 0 }));
  const of = (t: any): Injury[] =>
    (t?.missingPlayers ?? []).map((x: any) => ({
      name: x.player?.shortName ?? x.player?.name ?? "",
      flag: null,
      nat: null,
      photo: null,
      pos: x.player?.position ?? null,
      reason: "Не сыграет",
      unsure: x.type === "doubtful",
      status: x.type === "doubtful" ? "Doubtful" : "Out",
      slug: x.player?.slug,
    }));
  return { home: of(d.home), away: of(d.away) };
}

const closedSite = (key: string, url: string) =>
  persisted(
    `probe:${key}`,
    CLOSED,
    async () => {
      const r = await getRes(url, { retries: 0, timeout: 8000 });
      const body = await r.text();
      // 202 и короткая заглушка вместо страницы: это проверка браузера, а не ответ
      if (r.status === 202 || body.length < 3000) throw new SourceError("403");
      return null;
    },
    CLOSED,
  );

/** Проверяет запасные списки потерь и записывает ответ каждого. */
export async function backupInjuries(ev: EvFull, checks: SourceCheck[]): Promise<{ home: Injury[]; away: Injury[] } | null> {
  if (!SOFA[ev.cat]) return null;
  const [sofa] = await Promise.all([
    check(checks, "Sofascore", () => sofaMissing(ev), (r) => r.home.length + r.away.length > 0),
    ev.cat === "football" ? check(checks, "Transfermarkt", () => closedSite("transfermarkt", "https://www.transfermarkt.com/")) : null,
    ev.cat === "volleyball" ? check(checks, "Volleybox", () => closedSite("volleybox", "https://volleybox.net/")) : null,
  ]);
  return sofa;
}
