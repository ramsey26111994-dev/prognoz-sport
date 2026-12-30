import { boolean, index, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Прогнозы. До начала матча пересчитываются при изменении линии/состава, с началом — фиксируются. */
export const predictions = pgTable("predictions", {
  id: serial("id").primaryKey(),
  eventKey: text("event_key").notNull().unique(),
  kind: text("kind").notNull(),
  cat: text("cat").notNull(),
  sport: text("sport").notNull(),
  league: text("league").notNull(),
  home: text("home").notNull(),
  away: text("away").notNull(),
  homeLogo: text("home_logo"),
  awayLogo: text("away_logo"),
  commence: ts("commence").notNull(),
  pick: jsonb("pick").notNull(),
  market: text("market").notNull(),
  probability: real("probability").notNull(),
  odds: real("odds"),
  closeOdds: real("close_odds"),
  published: boolean("published").notNull(),
  retro: boolean("retro").notNull().default(false),
  status: text("status").notNull().default("pending"),
  scoreHome: integer("score_home"),
  scoreAway: integer("score_away"),
  settledAt: ts("settled_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Журнал калибровки и адаптации весов модели. */
export const adjustments = pgTable("adjustments", {
  id: serial("id").primaryKey(),
  eventKey: text("event_key").notNull(),
  label: text("label").notNull(),
  score: text("score").notNull(),
  component: text("component").notNull(),
  oldValue: real("old_value").notNull(),
  newValue: real("new_value").notNull(),
  reason: text("reason").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const meta = pgTable("meta", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** События вместе с собранной аналитикой: сайт поднимается с готовыми данными сразу после перезапуска. */
export const eventsCache = pgTable(
  "events_cache",
  {
    key: text("key").primaryKey(),
    commence: ts("commence").notNull(),
    payload: jsonb("payload").notNull(),
    enrich: jsonb("enrich"),
    detail: jsonb("detail"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("events_cache_commence_idx").on(t.commence)],
);

/** Экспрессы дня. Обычный состав фиксируется при создании; invalid pending
 * super-luck может быть безопасно заменён до старта, а результаты не стираются. */
export const expresses = pgTable("expresses", {
  id: text("id").primaryKey(),
  day: integer("day").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Готовые карточки событий: одна строка на событие, чтобы /api/event/[id] читал 1 запись вместо пересборки. */
export const eventSnapshots = pgTable("event_snapshots", {
  eventId: text("event_id").primaryKey(),
  status: text("status").notNull(),
  payload: jsonb("payload").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Ответы внешних источников: протоколы сыгранных матчей, отчёты о травмах, рейтинги. */
export const sourceCache = pgTable("source_cache", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  expires: ts("expires").notNull(),
});

/** Посетители: один хеш IP на день и счётчик просмотров. Сырой IP не храним. */
export const visits = pgTable(
  "visits",
  {
    day: integer("day").notNull(),
    ipHash: text("ip_hash").notNull(),
    views: integer("views").notNull().default(1),
    firstSeen: ts("first_seen").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.ipHash] }), index("visits_day_idx").on(t.day)],
);
