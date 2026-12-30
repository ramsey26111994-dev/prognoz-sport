import type { Game, RecView, SpecialLine, SpecialsView } from "@/lib/types";
import type { TopPickContext } from "@/lib/topPicks";

const NOW = Date.UTC(2026, 11, 30, 12);
const DAY = 86_400_000;

const game = (id: string, gf: number, ga: number, home = true, index = 0): Game => ({
  id,
  ts: NOW - (index + 1) * DAY,
  opp: home ? "Соперник" : "Команда А",
  oppLogo: null,
  home,
  gf,
  ga,
  r: gf > ga ? "W" : gf < ga ? "L" : "D",
  league: "Демо-лига",
});

const rec = (
  market: RecView["market"],
  sel: string,
  label: string,
  line: number | null,
  p: number,
  odds: number | null,
  book: string | null,
): RecView => ({
  market,
  sel,
  label,
  line,
  unit: null,
  p,
  pRaw: p,
  pStat: p,
  noVigP: Math.max(0.01, p - 0.05),
  odds,
  fair: 1 / p,
  book,
  edge: odds == null ? null : 0.05,
  ev: odds == null ? null : p * odds - 1,
  safe: false,
  status: "pending",
});

const special = (
  label: string,
  sel: string,
  line: number,
  p: number | null,
  odds: number | null,
  book: string | null,
  kind: SpecialLine["kind"] = "total",
): SpecialLine => ({
  kind,
  label,
  sel,
  line,
  p,
  noVigP: p == null || odds == null ? null : Math.max(0.01, p - 0.05),
  odds,
  book,
  edge: p == null || odds == null ? null : 0.05,
  ev: p == null || odds == null ? null : p * odds - 1,
  n: p == null ? 0 : 12,
});

const recommendations = [
  rec("total", "over", "ТБ 2.5", 2.5, 0.72, 1.88, "1xBet"),
  rec("btts", "yes", "Обе забьют — да", null, 0.68, 2.05, "Betfair"),
  rec("ml", "1", "П1 · Команда А", null, 0.55, 1.8, "Betfair"),
  rec("dc", "1X", "1X · Команда А не проиграет", null, 0.5, 2.2, "Betfair"),
  rec("hcp", "1", "Фора Команда А (+1.5)", 1.5, 0.6, 1.9, "1xBet"),
  rec("total", "under", "ТМ 2.5", 2.5, 0.28, 1.95, "1xBet"),
  // This row has a high estimate but no bookmaker price, so it cannot be a
  // takeable line and must not take a slot in the top three.
  rec("total", "over", "Модельная оценка без цены", 3.5, 0.95, null, null),
] as const;

const lines = [
  special("Тотал угловых", "over", 4.5, 0.78, 1.75, "Betfair"),
  special("Тотал угловых", "under", 4.5, 0.22, 2.1, "Betfair"),
  special("Карточки", "over", 4.5, 0.61, 1.9, "1xBet"),
  special("Обе забьют", "yes", 0, 0.66, 2.0, "Betfair"),
  special("Тотал угловых · наша линия", "over", 4.5, 0.95, null, null),
] as const;

const specials: SpecialsView = {
  at: NOW,
  source: { name: "Демо-источник", status: "fallback" },
  fixtureId: null,
  lines: [...lines],
  avg: { home: 2.2, away: 2.3, n: 12 },
  cards: { home: null, away: null, n: 0 },
  missing: [],
  note: "Демонстрационные значения для проверки интерфейса.",
};

const homeGames = [
  game("home-1", 1, 1, true, 0),
  game("home-2", 1, 0, true, 1),
  game("home-3", 1, 1, true, 2),
  game("home-4", 0, 1, true, 3),
  game("home-5", 1, 1, true, 4),
];
const awayGames = [
  game("away-1", 0, 1, false, 0),
  game("away-2", 1, 1, false, 1),
  game("away-3", 0, 1, false, 2),
  game("away-4", 1, 1, false, 3),
  game("away-5", 0, 1, false, 4),
];
const h2hGames = Array.from({ length: 10 }, (_, index) =>
  game(`h2h-${index}`, index < 7 ? 1 : 1, index < 7 ? 1 : 0, true, index),
);

/** Explicitly fictional values: this route is a visual test, not a live pick list. */
export const demoContext: TopPickContext = {
  recommendations: [...recommendations],
  specials,
  homeGames,
  awayGames,
  h2hGames,
  homeName: "Команда А",
  awayName: "Команда Б",
  homeAbbr: "А",
  awayAbbr: "Б",
  homeLogo: null,
  awayLogo: null,
  league: "Демо-лига",
};
