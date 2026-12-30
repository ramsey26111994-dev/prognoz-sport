export type Day = "today" | "tomorrow" | "live" | "past" | "delayed";
export type Cat = "football" | "hockey" | "basketball" | "tennis" | "volleyball" | "esports";
export type Market = "ml" | "dc" | "total" | "hcp" | "btts";
export type PickStatus = "pending" | "won" | "lost" | "void";
export type MissTag = "variance" | "model_error" | "external_shock" | "fatigue_factor";
export type ProbTier = "high" | "mid" | "low";

/** Тип карточки. Без kind — старые обычные экспрессы дня. */
export type ExpressKind = "daily" | "super-confident" | "super-luck";

export interface SourceTag {
  name: string;
  status: "ok" | "fallback" | "no_data";
  note?: string;
}

/** Результат реального обращения к источнику: показываем, что именно проверили и чем это закончилось. */
export type CheckStatus = "ok" | "empty" | "403" | "404" | "rate" | "error";
export interface SourceCheck {
  name: string;
  status: CheckStatus;
  note?: string;
}

export interface FactorItem {
  name: string;
  value: string;
  impact: string;
}

export interface RestSide {
  days: number | null;
  hours: number | null;
  lastTs: number | null;
  lastOpp: string | null;
  freshness: number; // 0..100
  label: string;
  tone: "danger" | "warn" | "optimal" | "good" | "rust" | "unknown";
}

export interface RestComparison {
  home: RestSide;
  away: RestSide;
  diffDays: number | null;
  /** Сдвиг вероятности в пользу хозяев (+) или гостей (-), в п.п. */
  shiftPp: number;
  summary: string;
}

export type LineUnit = "sets" | "games";

export interface Pick {
  market: Market;
  /** 1 | 2 | 1X | X2 | over | under | yes | no */
  sel: string;
  label: string;
  line: number | null;
  /** Единица линии в теннисе и волейболе: сеты или геймы */
  unit?: LineUnit | null;
  /** Калиброванная вероятность модели p_model */
  p: number;
  /** Вероятность до калибровки: на ней калибровка и обучается */
  pRaw?: number;
  /** Сырая вероятность стат-модели до калибровки */
  pStat: number | null;
  /** Вероятность букмекера без маржи (no-vig) */
  noVigP: number | null;
  /** Использованный кф (лучшая доступная книга) */
  odds: number | null;
  /** Кф открытия линии (для расчёта CLV) */
  openOdds?: number | null;
  /** Кф на момент первой публикации этого же исхода: точка отсчёта CLV */
  firstOdds?: number | null;
  book: string | null;
  /** Справедливый модельный кф = 1 / p_model */
  fair: number;
  /** Перевес над линией без маржи: p_model - no_vig_p */
  edge: number | null;
  /** Математическое ожидание: p_model * odds - 1 */
  ev: number | null;
  /** Основной валуйный прогноз для банка */
  published: boolean;
  /** Fallback по слабым данным (1–2 игры / только рейтинги): только для показа, вне банка и экспрессов */
  lowConf?: boolean;
  score: [number, number] | null;
  factors: string[];
  factorDetails?: FactorItem[];
  /** Шансы на победу после всех поправок: ими подписаны полоса исхода и вывод */
  winP?: { h: number; d: number | null; a: number };
  restShiftPp?: number;
  why: string;
  verdict?: string;
  modelName?: string;
  modelVer?: string;
  /** Ревизия правил отбора, с которыми посчитан прогноз */
  rulesRev?: number;
  fixedAt?: number;
  /** Рекомендации и оценка рынков по матчу */
  recs?: {
    market: Market;
    sel: string;
    label: string;
    line: number | null;
    /** Единица линии нужна для точного расчёта результата после матча. */
    unit?: LineUnit | null;
    p: number;
    /** Вероятность до калибровки для явного high-confidence отбора. */
    pRaw?: number;
    /** Статистическая оценка сохраняется для строгого отбора экспрессов. */
    pStat?: number | null;
    noVigP: number | null;
    odds: number | null;
    fair: number;
    book: string | null;
    edge: number | null;
    ev: number | null;
    safe: boolean;
  }[];
  pMarket: number | null;
  /** Массовые потери состава: уверенность снижена, пороги отбора подняты */
  uncertain?: boolean;
  /** Отпечаток кадровых новостей, с которыми посчитан прогноз */
  newsSig?: string;
  /** Прогнозы, снятые из-за новостей о составе: показываются как архивные */
  superseded?: { label: string; p: number; odds: number | null; at: number; reason: string; changes?: PlayerChange[] }[];
}

/** Важное изменение по ключевому игроку (tier 1): не играет / под вопросом / вернулся в строй */
export interface PlayerChange {
  name: string;
  side: "h" | "a" | null;
  status: "out" | "unsure" | "back";
  photo: string | null;
}

export interface PredView extends Pick {
  status: PickStatus;
  retro: boolean;
  clv?: number | null;
  /** Прогноз был пересчитан сегодня (травма/линия) — для бейджа в списке матчей */
  updatedToday?: boolean;
}

export type KitPattern =
  | "plain"
  | "stripes"
  | "hoops"
  | "halves"
  | "sash"
  | "sleeves"
  | "band"
  | "cross";

export interface TeamColors {
  primary: string;
  secondary: string;
  /** Signature kit pattern in the secondary colour; absent = plain shirt. */
  pattern?: KitPattern;
}

export interface Ev {
  key: string;
  kind: "sport" | "esport";
  cat: Cat;
  game?: string;
  sport: string;
  league: string;
  country: string;
  leagueKey: string;
  prio: number;
  home: string;
  away: string;
  homeAbbr: string;
  awayAbbr: string;
  homeLogo: string | null;
  awayLogo: string | null;
  homeFlag?: string | null;
  awayFlag?: string | null;
  homeCountry?: string | null;
  awayCountry?: string | null;
  /** Суммарная рыночная стоимость состава, готовая строка («€850m»); только футбол */
  homeValue?: string | null;
  awayValue?: string | null;
  colors?: { home: TeamColors; away: TeamColors };
  surface?: string | null;
  ts: number;
  /** Момент фактического завершения матча для строгой сортировки «Прошедших» сверху вниз */
  finishedAt?: number | null;
  state: "pre" | "in" | "post" | "off";
  status: string;
  hs: number | null;
  as: number | null;
  periods?: [number, number][];
  bo?: number | null;
  line?: { h: number; d: number | null; a: number; book: string } | null;
  /** Место в рейтинге ATP/WTA; в паре по одному числу на игрока, null внутри списка означает «без рейтинга» */
  ranks?: { tour: string; h: (number | null)[]; a: (number | null)[]; at: number; img?: (string | null)[] } | null;
  rest?: { h: number | null; a: number | null } | null;
  pred?: PredView | null;
  /** Данные дотянуты, но прогноза построить нельзя (нет формы, рейтингов и линии) */
  noCalc?: boolean;
  /** Explanation when no prediction can be calculated despite available odds. */
  noCalcNote?: string;
  source: string;
  fallbackNote?: string;
}

/** Служебные ссылки источника — на клиент не уходят. */
export interface EvFull extends Ev {
  /** LiveTennisAPI match id for server-side result reconciliation; stripped by view(). */
  ltaId?: number;
  /** SportScore provider identifiers. Never put these ids in `ref`: ref is Flashscore-specific. */
  sportScoreId?: string;
  sportScoreSlug?: string;
  sportScoreUrl?: string;
  /** OddsPapi fixture id, retained server-side for current and historical lookups. */
  oddspapiFixtureId?: string;
  /** Stable provider match id (for example Liquipedia's Match:ID_…). */
  esportsMatchId?: string;
  ref?: {
    id: string;
    h: string;
    a: string;
    stage: string;
    tour: string;
    url: string;
    hs: string;
    as: string;
    hCountry?: string;
    aCountry?: string;
  };
  /** Счёт основного времени: по нему рассчитываются 1X2, тотал, обе забьют и фора. */
  reg?: [number, number] | null;
}

export interface Game {
  id: string;
  ts: number;
  opp: string;
  oppLogo: string | null;
  home: boolean;
  gf: number;
  ga: number;
  r: "W" | "D" | "L";
  league: string;
  surface?: string | null;
  /** Теннис: игрок снялся по ходу матча */
  ret?: boolean;
}

export interface OddsBook1X2 {
  book: string;
  prio: number;
  h: number;
  d: number | null;
  a: number;
  openH?: number | null;
  openD?: number | null;
  openA?: number | null;
}

export interface Odds {
  books: OddsBook1X2[];
  /** победа с учётом овертайма (хоккей) */
  ot: { book: string; prio: number; h: number; a: number; openH?: number | null; openA?: number | null }[];
  dc: { book: string; prio: number; hx: number; xa: number }[];
  btts: { book: string; prio: number; yes: number; no: number; openYes?: number | null; openNo?: number | null }[];
  totals: { book: string; prio: number; line: number; unit?: LineUnit | null; over: number; under: number; openOver?: number | null; openUnder?: number | null }[];
  hcps: { book: string; prio: number; line: number; unit?: LineUnit | null; h: number; a: number; openH?: number | null; openA?: number | null }[];
  source?: SourceTag;
}

export interface Injury {
  name: string;
  flag: string | null;
  nat: string | null;
  photo: string | null;
  pos?: string | null;
  reason: string;
  unsure: boolean;
  /** Статус из официального отчёта: Out, Doubtful, Questionable, Probable */
  status?: InjuryStatus;
  /** Не из официального списка, а вывод по протоколам последних матчей */
  predicted?: boolean;
  id?: string;
  /** Слова имени латиницей: по ним один игрок узнаётся в разных источниках */
  slug?: string;
  impact?: PlayerImpact;
}

export type InjuryStatus = "Out" | "Doubtful" | "Questionable" | "Probable";

export interface PlayerImpact {
  tier: 1 | 2 | 3;
  mpg: number | null;
  usg: number | null;
  ppg: number | null;
  bpm: number | null;
  /** Сколько из последних матчей команды игрок пропустил */
  missed: number;
  games: number;
  /** Доля полного эффекта с учётом статуса и уже пропущенных матчей */
  weight: number;
  /** Вклад в шанс команды, п.п. (отрицательный) */
  pp: number;
  /** Минус к очкам своей команды и плюс к очкам соперника */
  off: number;
  def: number;
  /** Вклад в тотал матча */
  total: number;
}

export interface TeamImpact {
  pp: number;
  off: number;
  def: number;
  margin: number;
  /** Доля игровых минут, выбывшая из недавней ротации */
  minutes: number;
  starters: number;
}

export interface Impact {
  at: number;
  home: TeamImpact;
  away: TeamImpact;
  uncertain: boolean;
  /** Ключевой игрок выбыл уже после прошлого расчёта: линия могла не успеть это учесть */
  late: number;
  /** Точка отсчёта для late: линия и потери до новости */
  ref: { p: number; net: number; at: number } | null;
  games: number;
  checks: SourceCheck[];
  sig: string;
}

export interface Enrich {
  at: number;
  home: Game[];
  away: Game[];
  h2h: Game[];
  /** Все реальные bookmaker rows для отображения, включая дополнительные источники. */
  odds: Odds | null;
  /** Линия, которую модель и расчёт impact используют как входные данные.
   * Optional только для старых кэшированных записей: там odds ещё был единственной линией. */
  modelOdds?: Odds | null;
  /** Последние реальные bookmaker rows SportScore, сохранённые отдельно для обновления кэша. */
  sportScoreOdds?: Odds | null;
  /** Отдельная линия OddsPapi, чтобы кэш не смешивал текущие и исторические снимки. */
  oddspapiOdds?: Odds | null;
  oddsChecks?: SourceCheck[];
  injuries: { home: Injury[]; away: Injury[] } | null;
  injurySource: SourceTag;
  injuryChecks?: SourceCheck[];
  /** Отдельные проверки формы и личных встреч; не смешиваем их с травмами. */
  formChecks?: SourceCheck[];
  impact?: Impact | null;
  rating?: { h: number; a: number } | null;
  /** Турнирная таблица и текущая серия: лидер конференции и серия побед должны
   *  влиять на фаворита, а не только на последние 10 игр и линию. */
  standing?: { hPos: number; aPos: number; hWinPct: number; aWinPct: number; hStreak: number; aStreak: number; hPpg?: number | null; aPpg?: number | null } | null;
  /** Матчи команд из второго источника: в них есть угловые и карточки каждого матча */
  apiMatches?: { home: unknown[]; away: unknown[] } | null;
  tennisRanks?: {
    hRank: number | null;
    hPts: number | null;
    aRank: number | null;
    aPts: number | null;
    source: string;
  } | null;
}

export interface Player {
  id: string;
  name: string;
  number: string | null;
  flag: string | null;
  nat: string | null;
  photo: string | null;
  role: string | null;
  rating: number | null;
  /** «старт 4 из 5»: на чём основан прогнозируемый состав */
  freq?: string;
  /** Рыночная стоимость Transfermarkt, уже отформатированная («€8m»); серверная подсказка для доски составов */
  value?: string;
  /** Живая цена из payload источника состава (EUR), если источник её отдал */
  valueEur?: number;
}

export interface Lineup {
  formation: string | null;
  /** Звенья/группы; в каждом ряды от своих ворот/задней линии к атаке. */
  units: { name: string; rows: Player[][] }[];
  bench: Player[];
  confirmed: boolean;
  /** Собран моделью по последним матчам, а не опубликован */
  predicted?: boolean;
  source: SourceTag;
}

export interface Leader {
  name: string;
  photo: string | null;
  flag: string | null;
  sub: string;
  value: number;
  text: string;
  /** Номер и позиция помогают сопоставить фото между источниками с разными языками имён. */
  number?: string | null;
  role?: string | null;
}

export interface TableRow {
  pos: number;
  team: string;
  id: string;
  logo: string | null;
  played: number;
  w: number;
  d: number;
  l: number;
  goals: string;
  pts: number;
}

export interface TennisProfile {
  rank: number | null;
  points: number | null;
  country: string | null;
  flag: string | null;
  seasonWL: string;
  surface: string;
  surfaceWL: string;
  winPct: number;
  serveNote?: string;
}

export interface RecView {
  market: Market;
  sel: string;
  label: string;
  line: number | null;
  unit?: LineUnit | null;
  p: number;
  /** Raw probability is retained for old/new recommendation compatibility. */
  pRaw?: number;
  pStat?: number | null;
  noVigP: number | null;
  odds: number | null;
  fair: number;
  book: string | null;
  edge: number | null;
  ev: number | null;
  safe: boolean;
  status: PickStatus;
}

/** Одна линия специального рынка: наша вероятность, цена букмекера и перевес над ней. */
export interface SpecialLine {
  /** total — тотал; handicap — фора; home-total / away-total — индивидуальные тоталы */
  kind: "total" | "handicap" | "home-total" | "away-total";
  /** Название рынка: «Тотал угловых», «Фора угловых», «Угловые хозяев», «Угловые гостей» */
  label: string;
  /** Исход: over / under для тоталов, 1 / 2 для фор, yes / no для «обе забьют» */
  sel: string;
  /** Линия: 9.5, -1.5, 4.5 */
  line: number;
  /** Наша вероятность исхода по статистике угловых */
  p: number | null;
  /** Вероятность букмекера без маржи */
  noVigP: number | null;
  /** Коэффициент букмекера */
  odds: number | null;
  book: string | null;
  /** Перевес нашей оценки над линией: p − noVigP */
  edge: number | null;
  /** Математическое ожидание: p × кф − 1 */
  ev: number | null;
  /** На скольких матчах посчитана наша оценка */
  n: number;
}

/** Рынки угловых в карточке события. */
export interface SpecialsView {
  at: number;
  source: SourceTag | null;
  /** id матча в источнике, по которому взяты линии */
  fixtureId: number | null;
  /** Угловые, карточки, фолы, обе забьют — одной лентой */
  lines: SpecialLine[];
  /** Средние угловые команд по нашим данным: сколько подаёт каждая */
  avg: { home: number | null; away: number | null; n: number };
  /** Средние карточки команд по нашим данным */
  cards: { home: number | null; away: number | null; n: number };
  /** Рынки, по которым линии нет: «рынок угловых недоступен: …» и тому подобное */
  missing: string[];
  /** Пояснение для пользователя */
  note: string;
}
/** Прежние названия — оставлены, чтобы не ломать уже написанный код */
export type CornersLine = SpecialLine;
export type CornersView = SpecialsView;

export interface Detail {
  at: number;
  enrich: Enrich | null;
  rest: RestComparison;
  recommendations: RecView[];
  liveProb: { h: number; d: number | null; a: number; note: string } | null;
  stats: { label: string; h: string; a: string; hv: number; av: number }[];
  /** Отдельный источник протокола, чтобы не подписывать SportScore как Flashscore. */
  statsSource?: SourceTag;
  incidents: { side: 1 | 2; min: string; type: string; name: string }[];
  table: { rows: TableRow[]; homeId: string; awayId: string; source: SourceTag } | null;
  tennis: { surface: string; tour: string; home: TennisProfile; away: TennisProfile; source: SourceTag } | null;
  lineups: { home: Lineup | null; away: Lineup | null; checks?: SourceCheck[] };
  leaders: { home: Leader[]; away: Leader[]; label: string; source: SourceTag } | null;
  leaderChecks?: SourceCheck[];
  /** Кадровые потери: официальный список или вывод по последним матчам */
  losses?: { home: Injury[]; away: Injury[]; official: boolean; games: number; /** Хватило ли полных заявок, чтобы судить о пропусках */ judged: { home: boolean; away: boolean }; checks: SourceCheck[] } | null;
  tableChecks?: SourceCheck[];
  matrix: number[][] | null;
  probs: { h: number; d: number | null; a: number } | null;
  noVigProbs: { h: number; d: number | null; a: number; book: string } | null;
  colors: { home: TeamColors; away: TeamColors };
  /** Специальные рынки: угловые, карточки, фолы, обе забьют */
  corners?: SpecialsView | null;
}

export interface PlattParams {
  a: number;
  b: number;
  n: number;
}

export interface LearnedWeights {
  statWeightByCat: Record<Cat, number>;
  goalScaleByCat: Record<Cat, number>;
  homeModByCat: Record<Cat, number>;
  restWeight: number;
  sosGuard: number;
  trainedCount: number;
  /** Доп. требуемый edge (доля) по ключу «вид спорта:рынок»: растёт, когда модель
   *  систематически завышает шансы именно этого вида ставок (промахи завышали обещание). */
  edgeBumpByKey: Record<string, number>;
  /** Доп. требуемый edge (доля) по ключу «вид спорта:leagueKey»: лига систематически
   *  завышала шансы (Иран, женский баскетбол Китая и т.п.) — планку для неё поднимаем. */
  edgeBumpByLeague: Record<string, number>;
  /** Подпись и время последнего изменения лиговой надбавки (для отображения чипов). */
  edgeBumpLeagueMeta: Record<string, { label: string; at: number }>;
}

export interface ModelState {
  thr: Record<Market, number>;
  statWeight: number;
  recent: Record<Market, number[]>;
  /** Скользящая история исходов по ключу «вид спорта:рынок» для правила edgeBump. */
  keyRecent: Record<string, { p: number; won: boolean }[]>;
  /** Скользящая история исходов по ключу «вид спорта:leagueKey» для лигового edgeBump. */
  keyRecentLeague: Record<string, { p: number; won: boolean }[]>;
  streak: number;
  platt: Record<string, PlattParams>;
  learned: LearnedWeights;
}

export interface Bucket {
  n: number;
  won: number;
}

export interface BankRow {
  key: string;
  home: string;
  away: string;
  homeLogo: string | null;
  awayLogo: string | null;
  label: string;
  score: string;
  delta: number;
  at: number;
}

export interface MissRow extends BankRow {
  league: string;
  p: number;
  odds: number | null;
  tag: MissTag;
  tagLabel: string;
  why: string;
  lesson: string;
  retro: boolean;
}

export interface DayResult {
  won: number;
  lost: number;
  delta: number;
  /** Матчи этого дня, которые ещё не рассчитаны */
  pending: number;
}

export interface ExpressLeg {
  key: string;
  cat: Cat;
  home: string;
  away: string;
  homeLogo: string | null;
  awayLogo: string | null;
  league: string;
  ts: number;
  market: Market;
  sel: string;
  line: number | null;
  unit?: LineUnit | null;
  label: string;
  p: number;
  odds: number;
  /** Коэффициент букмекера; false — расчётный коэффициент модели */
  real: boolean;
  status: PickStatus;
  score?: string;
}

export interface Express {
  id: string;
  day: number;
  createdAt: number;
  legs: ExpressLeg[];
  p: number;
  odds: number;
  status: PickStatus;
  settledAt: number | null;
  /** Отсутствует у старых записей: это обычный экспресс дня. */
  kind?: ExpressKind;
  /** Этап отбора; fallback-значение видно пользователю, а не скрывается. */
  selectionStage?: string;
  /** Разбор незахода: что подвело и что изменено в отборе */
  analysis?: { key: string; label: string; tag: string; why: string; lesson: string }[];
}

export interface ExpressStats {
  n: number;
  won: number;
  lost: number;
  pending: number;
  /** Средняя обещанная вероятность рассчитанных экспрессов */
  expected: number | null;
  legs: Bucket;
  /** Полный архив завершённых карточек, newest first; без ограничения 12. */
  last: Express[];
  /** Поправка отбора: насколько вид ставки держит обещанную вероятность */
  factors: { key: string; name: string; n: number; promised: number; actual: number; k: number }[];
}

export interface OddsBucketStat {
  range: string;
  n: number;
  won: number;
  acc: number | null;
  roi: number | null;
}

export interface RestBucketStat {
  label: string;
  sub: string;
  n: number;
  won: number;
  acc: number | null;
  color: string;
}

export interface RestMatchSample {
  key: string;
  league: string;
  home: string;
  away: string;
  homeLogo: string | null;
  awayLogo: string | null;
  homeDays: number;
  awayDays: number;
  shiftPp: number;
}

export interface QuotaReport {
  target: number;
  todayEvents: number;
  todayPreds: number;
  tomorrowEvents: number;
  tomorrowPreds: number;
  bySportToday: Record<Cat, { events: number; preds: number }>;
  bySportTomorrow: Record<Cat, { events: number; preds: number }>;
  withLine: number;
  withH2H20: number;
  withH2HAny: number;
  noDataCount: number;
  expandedWindow: boolean;
  missingNotes: string[];
}

export interface CalibrationBucket {
  range: string;
  n: number;
  won: number;
  acc: number | null;
  promised: number | null;
  /** honest — заходит как обещано; over — модель завышает шанс; under — занижает; few — мало данных */
  verdict: "honest" | "over" | "under" | "few";
}

export interface StatsView {
  at: number;
  total: number;
  won: number;
  lost: number;
  pending: number;
  acc: number | null;
  /** Отобранные ставки с перевесом: часть общего пула */
  value: Bucket & { pending: number };
  bank: { start: number; stake: number; now: number; byOdds: number; curve: number[]; last: BankRow[]; today: DayResult; yesterday: DayResult };
  express: ExpressStats;
  /** Отдельная статистика новогодних супер-экспрессов; optional для старых snapshots. */
  superExpressStats?: ExpressStats;
  metrics: {
    brier: number | null;
    logLoss: number | null;
    avgClv: number | null;
    clvToday: number | null;
    avgEdge: number | null;
    avgEv: number | null;
  };
  calibration: CalibrationBucket[];
  oddsBuckets: OddsBucketStat[];
  restStats: {
    weightPp: number;
    buckets: RestBucketStat[];
    notable: RestMatchSample[];
  };
  chart: { acc: number; thr: number; label: string; won: boolean }[];
  chartRetro: boolean;
  bySport: { name: string; cat: string; n: number; won: number }[];
  byMarket: { market: Market; n: number; won: number; thr: number }[];
  misses: MissRow[];
  lessons: string[];
  adjustments: { id: number; label: string; score: string; component: string; from: number; to: number; reason: string; at: number }[];
  retro: { n: number; won: number; byOdds: number; bySport: { name: string; cat: string; n: number; won: number }[] };
  model: ModelState;
  config: Config;
  impact: string[];
  esports: Bucket & { total: number; avgOdds: number | null; retroN: number; retroWon: number };
}

export interface Config {
  pFallback: number;
  quoteSpread: number;
  modelVersion: string;
  rulesRev: number;
  statWeight: number;
  statWeightMin: number;
  statWeightMax: number;
  h2hWeight: number;
  injuryStep: number;
  restBaseWeight: number;
  formGames: number;
  homeEdge: { football: number; hockey: number; basketball: number };
  dixonColesRho: number;
  hockeyNegBinR: number;
  pMin: number;
  oddsMin: number;
  oddsMax: number;
  edgeMin: number;
  evMin: number;
  /** Второй путь отбора: уверенный исход с меньшим перевесом */
  pStrong: number;
  evStrong: number;
  /** Но и здесь модель обязана быть выше рынка хотя бы на 2 п.п. */
  edgeStrong: number;
  /** Пороги при массовых потерях в составе */
  edgeUncertain: number;
  evUncertain: number;
  thrBase: number;
  thrMax: number;
  noLineMinP: number;
  missWindow: number;
  missBelow: number;
  missStreak: number;
}

export type Counts = Record<Day, Record<string, number>>;

export interface Snapshot {
  /** Сборка сервера (VERCEL_GIT_COMMIT_SHA): клиент перезагружается при смене, чтобы не жить на старом бандле */
  buildId?: string;
  now: number;
  syncedAt: number;
  esportsAt: number;
  events: Ev[];
  counts: { sport: Counts; esport: Counts };
  quota: QuotaReport;
  partial?: boolean;
  express: Express[];
  /** Отдельный список супер-экспрессов; optional для старых snapshots. */
  superExpress?: Express[];
  stats: StatsView;
  /** «Сенсация дня»: один прогноз, где модель сильнее всего расходится с коэффициентом */
  sensational: Ev | null;
}
