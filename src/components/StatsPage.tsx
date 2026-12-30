"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import type { Cat, DayResult, Market, MissTag } from "@/lib/types";
import { hasLostLeg, isSuperExpress, mskDayOf, splitArchiveLost, splitShownExpresses } from "@/lib/expressOrder";
import { fmtDay, fmtTime, money, pct, plural, signed } from "@/lib/format";
import { useData } from "./data";
import { Accuracy, Area } from "./charts";
import { ExpressCard } from "./Express";
import { Block, Card, CatIcon, Logo } from "./ui";

const MN: Record<Market, string> = {
  ml: "Победа",
  dc: "Двойной шанс",
  total: "Тотал",
  hcp: "Фора",
  btts: "Обе забьют",
};

const CATS_RU: Record<string, string> = { football: "Футбол", hockey: "Хоккей", basketball: "Баскетбол", tennis: "Теннис", volleyball: "Волейбол", esports: "Киберспорт" };

const TAG_STYLE: Record<MissTag, string> = {
  variance: "bg-sky/15 text-sky border-sky/25",
  model_error: "bg-bad/15 text-bad border-bad/25",
  external_shock: "bg-gold/15 text-gold border-gold/25",
  fatigue_factor: "bg-away/15 text-away border-away/30",
};

const Num = ({ k, v, c = "", wrap = false, large = false }: { k: string; v: ReactNode; c?: string; wrap?: boolean; large?: boolean }) => (
  <div className="min-w-0">
    <div className={`tnum ${large ? "text-[22px]" : "text-[17px]"} font-bold leading-tight ${c}`}>{v}</div>
    <div className={`${wrap ? "leading-tight" : "truncate"} text-[11px] text-mut2`}>{k}</div>
  </div>
);

const Bar = ({ won, n }: { won: number; n: number }) => (
  <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${n ? "bg-bad/50" : "bg-raise"}`}>
    <div className="h-full bg-ok" style={{ width: `${n ? (won / n) * 100 : 0}%` }} />
  </div>
);

function Day({ name, d }: { name: string; d: DayResult }) {
  const tone = d.delta > 0 ? "border-ok/35 bg-ok/10 text-ok" : d.delta < 0 ? "border-bad/35 bg-bad/10 text-bad" : "border-line bg-panel2 text-mut";
  return (
    <div className={`rounded-xl border px-2.5 py-2 ${tone}`}>
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-fg/90">{name}</span>
        <span className="font-semibold">{d.delta > 0 ? "прибыль" : d.delta < 0 ? "убыток" : d.won + d.lost ? "в ноль" : "нет расчётов"}</span>
      </div>
      <div className="tnum mt-0.5 text-[18px] font-extrabold leading-tight">{signed(d.delta)}</div>
      <div className="tnum mt-0.5 text-[11px] text-mut">
        зашло {d.won}, мимо {d.lost}
        {d.pending > 0 && `, ждут ${d.pending}`}
      </div>
    </div>
  );
}

export function StatsPage() {
  const { snap, refresh } = useData();
  const s = snap.stats;
  const { bank, config: c, model: m, retro, metrics, restStats } = s;
  const n = s.won + s.lost;
  const ex = s.express;
  // Сверху — не более пяти свежих карточек и не более двух не зашедших (последние разобранные);
  // остальные проигравшие и мёртвые (нога уже проиграла) уходят в архив.
  const { shown: latestEx, archived: archivedSettledEx } = splitShownExpresses(ex.last.filter((x) => !isSuperExpress(x)));
  const deadDaily = (snap.express ?? [])
    .filter((x) => !isSuperExpress(x) && x.status === "pending" && hasLostLeg(x))
    .sort((a, b) => b.createdAt - a.createdAt);
  const archivedEx = [...deadDaily, ...archivedSettledEx];
  const openEx = (snap.express ?? []).filter((x) => !isSuperExpress(x) && x.status === "pending" && !hasLostLeg(x));
  const superCards = (snap.superExpress ?? (snap.express ?? []).filter(isSuperExpress)).filter(isSuperExpress);
  const superHistory = s.superExpressStats?.last ?? superCards
    .filter((x) => x.status !== "pending")
    .sort((a, b) => (b.settledAt ?? b.createdAt) - (a.settledAt ?? a.createdAt) || b.createdAt - a.createdAt);
  const { shown: latestSuper, archived: archivedSettledSuper } = splitShownExpresses(superHistory);
  const deadSuper = superCards
    .filter((x) => x.status === "pending" && hasLostLeg(x))
    .sort((a, b) => b.createdAt - a.createdAt);
  const archivedSuper = [...deadSuper, ...archivedSettledSuper];
  const openSuper = superCards.filter((x) => x.status === "pending" && !hasLostLeg(x));
  const superStats = s.superExpressStats;
  // В архивах виден только один проигравший — остальные за раскрывающейся кнопкой.
  const archivedLostSplit = splitArchiveLost(archivedEx);
  const archivedHiddenIds = new Set(archivedLostSplit.hiddenLost.map((x) => x.id));
  const superArchivedLostSplit = splitArchiveLost(archivedSuper);
  const superArchivedHiddenIds = new Set(superArchivedLostSplit.hiddenLost.map((x) => x.id));
  const [missShown, setMissShown] = useState(6);
  const [showAllArchivedLost, setShowAllArchivedLost] = useState(false);
  const [showAllSuperArchivedLost, setShowAllSuperArchivedLost] = useState(false);
  const [showAllLeagues, setShowAllLeagues] = useState(false);
  const [showAllAdj, setShowAllAdj] = useState(false);
  const [visitors, setVisitors] = useState<{ days: { date: string; unique: number; views: number }[]; today: { unique: number; views: number } } | null>(null);
  // При переходе в статистику не ждём следующего общего опроса: дневные
  // счётчики должны сразу получить актуальный снимок после расчёта матча.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // В 00:00 МСК текущий снимок ещё может принадлежать вчерашнему дню: дневные
  // счётчики («Зашло/Не зашло» модели и банк «Сегодня») должны сразу обнулиться
  // и начать новый день — сами, без перезагрузки страницы вручную.
  useEffect(() => {
    const tick = () => {
      if (mskDayOf(Date.now()) !== mskDayOf(snap.now)) void refresh();
    };
    const id = setInterval(tick, 20_000);
    return () => clearInterval(id);
  }, [snap.now, refresh]);
  useEffect(() => {
    fetch("/api/visitors").then((r) => (r.ok ? r.json() : null)).then((j) => j && setVisitors(j)).catch(() => {});
  }, []);
  const profit = bank.now - bank.start;
  const sports = n >= 5 ? s.bySport : retro.bySport;
  // Золотой ярлык относится ко всему верхнему блоку. Берём тот же дневной
  // набор, что и карточка банка: результаты по finishedAt, ожидание по старту,
  // обе границы определены в buildStats через мскDay (00:00 МСК).
  const today = bank.today;
  const todaySettled = today.won + today.lost;
  const todayTotal = todaySettled + today.pending;

  const comps: [string, string, string][] = [
    ["Линия без маржи", `${Math.round((1 - m.statWeight) * 100)}%`, "no-vig по острым книгам"],
    ["Стат-модель", `${Math.round(m.statWeight * 100)}%`, `до ${c.formGames} игр с затуханием`],
    ["Дни отдыха (B2B)", `±${restStats.weightPp.toFixed(1).replace(".", ",")} п.п.`, "штраф усталости < 38 ч"],
    ["Фильтр отбора", `p ≥ ${Math.round(c.pMin * 100)}%`, `кф ${c.oddsMin.toFixed(2)}–${c.oddsMax.toFixed(2)}`],
    ["Очные H2H", `до ±${Math.round(c.h2hWeight * 50)} п.п.`, "от 3 до 20 встреч"],
    ["Травмы", "до −15 п.п.", `баскетбол по роли игрока, иначе ${(c.injuryStep * 100).toFixed(1).replace(".", ",")} п.п. за основу`],
  ];

  const plattList = Object.entries(m.platt);

  return (
    <div>
      <h1 className="sr-only">Статистика, самообучение, отдых команд и банк</h1>

      {visitors && (visitors.today.unique > 0 || visitors.days.length > 0) && (
        <Card className="mb-3 p-3 sm:p-4">
          <div className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.08em] text-mut2">Посетители сайта</div>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="tnum text-[18px] font-bold">
              Сегодня: {visitors.today.unique} {plural(visitors.today.unique, "посетитель", "посетителя", "посетителей")}
              <span className="ml-1.5 text-[12px] font-semibold text-mut">· просмотров: {visitors.today.views}</span>
            </span>
            {visitors.days.length > 1 && (
              <span className="tnum text-[12px] text-mut">
                {visitors.days
                  .slice(0, -1)
                  .reverse()
                  .map((d) => `${d.date.slice(5)}: ${d.unique}`)
                  .join(" · ")}
              </span>
            )}
          </div>
        </Card>
      )}

      {/* ВЕРХНИЙ БЛОК: Актуальная формула, самообучение и онлайн-график */}
      <Card className="mb-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-[0.08em] text-lime">
              Самообучающаяся модель · {c.modelVersion}
            </div>
            <h2 className="text-[16.5px] font-extrabold">Формула прогноза и адаптация</h2>
          </div>
          <span className="tnum inline-flex flex-wrap items-center gap-2 text-[11px] text-mut2">
            <span>
              пересчёт {fmtDay(s.at)}, {fmtTime(s.at)} МСК
            </span>
            <span className="inline-flex whitespace-nowrap rounded-full border border-gold/35 bg-gold/10 px-2 py-0.5 font-semibold text-gold">
              за сегодня
            </span>
          </span>
        </div>

        <div aria-live="polite" className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 rounded-xl bg-panel2 p-2.5 sm:gap-x-6">
          <div className="min-w-0 space-y-3 px-6 sm:px-7">
            <Num k="Всего прогнозов" v={todayTotal} wrap large />
            <Num k="Ждут расчёта" v={today.pending} wrap large />
          </div>
          <div className="min-w-0 px-1 text-center">
            <Num k="Точность" v={todaySettled ? pct(today.won / todaySettled) : "—"} c="text-lime" wrap large />
          </div>
          <div className="min-w-0 space-y-3 px-6 text-right sm:px-7">
            <Num k="Зашло" v={today.won} c="text-ok" wrap large />
            <Num k="Не зашло" v={today.lost} c="text-bad" wrap large />
          </div>
        </div>

        {!n && retro.n > 0 && <p className="mt-1.5 text-[11px] text-gold">Прогнозы до старта ещё не сыграли: показана проверка на уже завершённых матчах, рассчитанных задним числом.</p>}

        <div className="mt-2.5 rounded-xl border border-line bg-panel2 px-3 py-2 text-[12px] leading-relaxed text-mut">
          <b className="text-fg">p_model</b> = Platt( no_vig × {(1 - m.statWeight).toFixed(2).replace(".", ",")} + p_stat ×{" "}
          {m.statWeight.toFixed(2).replace(".", ",")} ± отдых ± H2H ± травмы ) ·{" "}
          <b className="text-lime">отбор: p ≥ {Math.round(c.pMin * 100)}%, кф ≥ {c.oddsMin.toFixed(2)}, edge ≥ +{Math.round(c.edgeMin * 100)}%, EV ≥ +{Math.round(c.evMin * 100)}%; либо p ≥ {Math.round(c.pStrong * 100)}%, edge ≥ +{Math.round(c.edgeStrong * 100)}% и EV ≥ +{Math.round(c.evStrong * 100)}%</b>
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {comps.map(([k, v, d]) => (
            <div key={k} className="rounded-xl bg-panel2 px-2.5 py-2">
              <div className="truncate text-[11px] text-mut">{k}</div>
              <div className="tnum mt-0.5 text-[14px] font-bold text-fg">{v}</div>
              <div className="mt-0.5 text-[10px] leading-tight text-mut2">{d}</div>
            </div>
          ))}
        </div>

        <div className="mt-3 grid min-w-0 gap-2.5 lg:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-line bg-panel2 p-2">
            <b className="block text-[12px] text-fg">Онлайн-динамика точности</b>
            <span className="mb-1 block text-[10.5px] leading-tight text-mut2">
              {s.chartRetro ? `последние ${s.chart.length} исходов · вкл. расчёт задним числом` : `последние ${s.chart.length} исходов`}
            </span>
            {s.chart.length ? (
              <>
                <Accuracy pts={s.chart} />
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-mut">
                  <span className="flex items-center gap-1.5">
                    <span className="h-0.5 w-3.5 bg-lime" />
                    точность (окно 10)
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-3.5 border-t-2 border-dashed border-gold" />
                    порог {c.thrBase}%
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-bad" />
                    промах
                  </span>
                </div>
              </>
            ) : (
              <p className="py-8 text-center text-[12px] text-mut">Ожидаем расчёта первых завершённых событий.</p>
            )}
          </div>

          <div className="min-w-0 rounded-xl border border-line bg-panel2 p-2">
            <div className="text-[11.5px] font-bold text-fg">Самообучение на завершённых событиях</div>
            <ul className="mt-1 space-y-1 text-[11px] leading-snug text-mut">
              {s.impact.map((x) => (
                <li key={x} className="flex gap-1.5">
                  <span className="text-lime">•</span>
                  <span>{x}</span>
                </li>
              ))}
            </ul>

            {(() => {
              const meta = m.learned?.edgeBumpLeagueMeta ?? {};
              const leagues = Object.entries(m.learned?.edgeBumpByLeague ?? {})
                .filter(([, v]) => v > 0)
                .sort((a, b) => (meta[b[0]]?.at ?? 0) - (meta[a[0]]?.at ?? 0) || b[1] - a[1]);
              const shown = showAllLeagues ? leagues : leagues.slice(0, 15);
              return (
                <>
                  {shown.map(([k, v]) => {
                    const [ck] = k.split(":");
                    return (
                      <span key={k} className="tnum mt-1.5 inline-block rounded bg-gold/15 px-2 py-0.5 text-[10px] text-gold">
                        {CATS_RU[ck] ?? ck} · {meta[k]?.label ?? "лига"}: требуемый edge +{Math.round(v * 100)} п.п. (лига завышала шанс)
                      </span>
                    );
                  })}
                  {leagues.length > 15 && (
                    <button type="button" onClick={() => setShowAllLeagues(!showAllLeagues)} className="mt-1.5 block text-[11px] font-semibold text-mut hover:text-fg">
                      {showAllLeagues ? "Свернуть" : `Показать ещё ${leagues.length - 15} лиг (архив)`}
                    </button>
                  )}
                </>
              );
            })()}

            {Object.entries(m.learned?.edgeBumpByKey ?? {})
              .filter(([, v]) => v > 0)
              .map(([k, v]) => {
                const [ck, mk] = k.split(":");
                return (
                  <span key={k} className="tnum mt-1.5 inline-block rounded bg-gold/15 px-2 py-0.5 text-[10px] text-gold">
                    {CATS_RU[ck] ?? ck} · {MN[mk as Market] ?? mk}: требуемый edge +{Math.round(v * 100)} п.п. (промахи завышали шанс)
                  </span>
                );
              })}

            {plattList.length > 0 && (
              <div className="tnum mt-1.5 flex min-w-0 flex-wrap gap-1 text-[10px]">
                {plattList.map(([catKey, p]) => (
                  <span key={catKey} className="rounded bg-panel px-2 py-0.5 text-mut">
                    {CATS_RU[catKey.split(":")[0]] ?? catKey}: <b className="text-fg">a={p.a.toFixed(2)}</b>, b={p.b >= 0 ? `+${p.b.toFixed(2)}` : p.b.toFixed(2)} ({p.n})
                  </span>
                ))}
              </div>
            )}

            {s.adjustments.length > 0 && (
              <div className="mt-1.5 min-w-0 space-y-1">
                {(showAllAdj ? s.adjustments : s.adjustments.slice(0, 4)).map((a) => (
                  <div key={a.id} className="flex min-w-0 items-center gap-2 rounded-lg bg-bad/10 px-2 py-1 text-[11px]">
                    <span className="tnum shrink-0 rounded bg-bad/20 px-1.5 py-0.5 text-[11px] font-bold text-bad">{a.score}</span>
                    <div className="min-w-0 flex-1 truncate">
                      <b>{a.label}</b> · <span className="text-mut">{a.component}</span>
                    </div>
                    <b className="tnum shrink-0 text-gold">
                      {a.from} → {a.to}
                    </b>
                  </div>
                ))}
                {s.adjustments.length > 4 && (
                  <button type="button" onClick={() => setShowAllAdj(!showAllAdj)} className="block pt-1 text-[11px] font-semibold text-mut hover:text-fg">
                    {showAllAdj ? "Свернуть" : `Показать ещё ${s.adjustments.length - 4} исправлений (архив)`}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* ЯРКИЙ БЛОК ОТДЫХА КОМАНД В СТАТИСТИКЕ */}
      <Card className="mb-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-[0.08em] text-sky">Календарный фактор и восстановление</div>
            <h2 className="text-[16px] font-extrabold">Графа отдыха команд: кто сколько дней отдыхал</h2>
          </div>
          <span className="tnum rounded-full border border-lime/35 bg-lime/12 px-2.5 py-0.5 text-[11px] font-bold text-lime">
            вес в модели: ±{restStats.weightPp.toFixed(1).replace(".", ",")} п.п.
          </span>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {restStats.buckets.map((b) => (
            <div key={b.label} className="rounded-xl border border-line bg-panel2 p-2.5">
              <div className="text-[12px] font-bold text-fg">{b.label}</div>
              <div className="text-[10.5px] text-mut2">{b.sub}</div>
              <div className="mt-2 flex items-baseline justify-between">
                <b className="tnum text-[18px] font-extrabold" style={{ color: b.color }}>
                  {b.acc != null ? `${b.acc}%` : "—"}
                </b>
                <span className="tnum text-[11px] text-mut">
                  {b.won} из {b.n} зашло
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raise">
                <div className="h-full rounded-full" style={{ width: `${b.acc ?? 0}%`, background: b.color }} />
              </div>
            </div>
          ))}
        </div>

        {restStats.notable.length > 0 && (
          <div className="mt-3">
            <div className="mb-1.5 text-[12px] font-semibold text-mut">
              Ближайшие матчи с максимальной разницей в отдыхе команд:
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {restStats.notable.map((item) => {
                const homeFresher = item.homeDays > item.awayDays;
                return (
                  <Link
                    key={item.key}
                    href={`/match/${encodeURIComponent(item.key)}`}
                    prefetch={false}
                    className="rounded-xl border border-line bg-panel2 p-2.5 hover:border-line2"
                  >
                    <div className="truncate text-[10.5px] text-mut2">{item.league}</div>
                    <div className="mt-1.5 space-y-1.5 text-[12px]">
                      <div className="flex items-center gap-2">
                        <Logo src={item.homeLogo} abbr={item.home} size={20} />
                        <span className="min-w-0 flex-1 truncate font-semibold">{item.home}</span>
                        <span
                          className={`tnum shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold ${
                            item.homeDays < 1.7 ? "bg-bad/18 text-bad" : homeFresher ? "bg-ok/18 text-ok" : "bg-raise text-mut"
                          }`}
                        >
                          {item.homeDays.toFixed(1).replace(".", ",")} дн.
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Logo src={item.awayLogo} abbr={item.away} size={20} />
                        <span className="min-w-0 flex-1 truncate font-semibold">{item.away}</span>
                        <span
                          className={`tnum shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold ${
                            item.awayDays < 1.7 ? "bg-bad/18 text-bad" : !homeFresher ? "bg-ok/18 text-ok" : "bg-raise text-mut"
                          }`}
                        >
                          {item.awayDays.toFixed(1).replace(".", ",")} дн.
                        </span>
                      </div>
                    </div>
                    <div className="tnum mt-2 flex items-center justify-between border-t border-line pt-1.5 text-[10.5px]">
                      <span className="text-mut2">Поправка в прогноз</span>
                      <b className="text-lime">
                        {item.shiftPp > 0 ? "+" : ""}
                        {item.shiftPp.toFixed(1).replace(".", ",")} п.п. ({homeFresher ? "П1" : "П2"})
                      </b>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </Card>

      <div className="gap-3 lg:columns-2">
        {/* ВИРТУАЛЬНЫЙ ОНЛАЙН-БАНК 1 000 000 ₽ (±5 000 ₽) */}
        <Block sub="Онлайн-банк" title="Виртуальный банк (1 000 000 ₽)" hint={`фикс. шаг ±${money(bank.stake)}`}>
          <div className="flex items-end justify-between gap-2">
            <div>
              <div className="tnum text-[26px] font-extrabold leading-none">{money(bank.now)}</div>
              <div className="mt-1 text-[11.5px] text-mut2">стартовый капитал {money(bank.start)}</div>
            </div>
            <b className={`tnum text-[16px] ${profit > 0 ? "text-ok" : profit < 0 ? "text-bad" : "text-mut"}`}>{signed(profit)}</b>
          </div>
          <div className="mt-3 overflow-hidden rounded-xl bg-panel2">
            <Area data={bank.curve} base={bank.start} />
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <Day name="Сегодня" d={bank.today} />
            <Day name="Вчера" d={bank.yesterday} />
          </div>
          <div className="mt-2.5 grid grid-cols-3 gap-2">
            <Num k="Плюс (+5 000 ₽)" v={s.won} c="text-ok" />
            <Num k="Минус (−5 000 ₽)" v={s.lost} c="text-bad" />
            <Num k="Ждут расчёта" v={s.pending} />
          </div>
          <p className="mt-2 text-[11.5px] text-mut2">
            В счёте главный прогноз каждого матча, сделанный до старта. Расчёт сразу после финального счёта: зашёл <b className="text-ok">+5 000 ₽</b>, мимо{" "}
            <b className="text-bad">−5 000 ₽</b>.
          </p>
          {bank.last.length > 0 && (
            <div className="mt-2">
              {bank.last.map((r) => (
                <Link
                  key={r.key}
                  href={`/match/${encodeURIComponent(r.key)}`}
                  prefetch={false}
                  className="flex items-center gap-2 border-t border-line py-2 hover:bg-white/[0.02]"
                >
                  <Logo src={r.homeLogo} abbr={r.home} size={22} />
                  <Logo src={r.awayLogo} abbr={r.away} size={22} />
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{r.label}</span>
                  <span className="tnum text-[12px] text-mut2">{r.score}</span>
                  <b className={`tnum w-[76px] text-right text-[12.5px] ${r.delta > 0 ? "text-ok" : "text-bad"}`}>{signed(r.delta)}</b>
                </Link>
              ))}
            </div>
          )}
        </Block>

        {/* ЭКСПРЕССЫ: сверху свежие (не более одного не зашедшего), остальное — в архиве ниже */}
        <Block sub="Экспрессы" title="Последние 5 экспрессов и разбор" hint={ex.pending ? `открыто ${ex.pending}` : undefined}>
          <div className="grid grid-cols-4 gap-2 rounded-xl bg-panel2 p-2.5">
            <Num k="Зашло" v={ex.won} c="text-ok" />
            <Num k="Не зашло" v={ex.lost} c="text-bad" />
            <Num k="Заходит" v={ex.n ? pct(ex.won / ex.n) : "—"} c="text-lime" />
            <Num k="Ожидалось" v={ex.expected != null ? pct(ex.expected) : "—"} />
          </div>
          {ex.legs.n > 0 && (
            <div className="tnum mt-2 flex items-center gap-2 text-[12px]">
              <span className="shrink-0 text-mut">События внутри</span>
              <Bar won={ex.legs.won} n={ex.legs.n} />
              <span className="text-mut2">
                {ex.legs.won}/{ex.legs.n}
              </span>
              <b>{pct(ex.legs.won / ex.legs.n)}</b>
            </div>
          )}
          {ex.factors.length > 0 && (
            <div className="mt-2.5">
              <div className="text-[12px] font-semibold">Как результаты меняют отбор</div>
              <div className="mt-1 space-y-1">
                {ex.factors.map((f) => (
                  <div key={f.key} className="tnum flex items-center gap-2 rounded-lg bg-panel2 px-2.5 py-1.5 text-[11.5px]">
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="shrink-0 text-mut2">
                      обещано {pct(f.promised)}, факт {pct(f.actual)}
                    </span>
                    <b className={`w-10 shrink-0 text-right ${f.k < 1 ? "text-bad" : "text-ok"}`}>×{f.k.toFixed(2).replace(".", ",")}</b>
                  </div>
                ))}
              </div>
            </div>
          )}
          {latestEx.length > 0 ? (
            <div className="mt-2.5 space-y-2">
              {latestEx.map((x) => (
                <ExpressCard key={x.id} x={x} now={snap.now} />
              ))}
            </div>
          ) : (
            <p className="mt-2.5 text-[12px] text-mut">Первые экспрессы ещё играются. Результат и разбор появятся здесь сразу после последнего матча.</p>
          )}
        </Block>

        {/* НОВОГОДНИЕ СУПЕР-ЭКСПРЕССЫ: отдельная статистика, latest 5 и полный архив */}
        <div id="super-expresses">
          <Block sub="Новогодний блок" title="Супер экспрессы: статистика и архив" hint={superStats?.pending ? `открыто ${superStats.pending}` : undefined}>
            <div className="grid grid-cols-4 gap-2 rounded-xl border border-gold/20 bg-gold/[0.04] p-2.5">
              <Num k="Зашло" v={superStats?.won ?? 0} c="text-ok" />
              <Num k="Не зашло" v={superStats?.lost ?? 0} c="text-bad" />
              <Num k="Заходит" v={superStats?.n ? pct(superStats.won / superStats.n) : "—"} c="text-lime" />
              <Num k="Ожидалось" v={superStats?.expected != null ? pct(superStats.expected) : "—"} />
            </div>
            {superStats && superStats.legs.n > 0 && (
              <div className="tnum mt-2 flex items-center gap-2 text-[12px]">
                <span className="shrink-0 text-mut">События внутри</span>
                <Bar won={superStats.legs.won} n={superStats.legs.n} />
                <span className="text-mut2">{superStats.legs.won}/{superStats.legs.n}</span>
                <b>{pct(superStats.legs.won / superStats.legs.n)}</b>
              </div>
            )}
            {latestSuper.length > 0 ? (
              <div className="mt-2.5 space-y-2">
                {latestSuper.map((x) => <ExpressCard key={x.id} x={x} now={snap.now} />)}
              </div>
            ) : (
              <p className="mt-2.5 text-[12px] text-mut">Супер-экспрессы появятся здесь после вечерней генерации. Их результаты и разбор сохранятся в архиве.</p>
            )}
            {archivedSuper.length > 0 && (
              <div className="mt-3 border-t border-gold/20 pt-2.5">
                <div className="mb-2 text-[12px] font-semibold text-gold">Архив супер-экспрессов · {archivedSuper.length}</div>
                <div className="grid items-start gap-2 md:grid-cols-2 xl:grid-cols-3">
                  {archivedSuper
                    .filter((x) => showAllSuperArchivedLost || !superArchivedHiddenIds.has(x.id))
                    .map((x) => <ExpressCard key={x.id} x={x} now={snap.now} />)}
                </div>
                {superArchivedLostSplit.hiddenLost.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAllSuperArchivedLost((v) => !v)}
                    className="mt-2 w-full rounded-lg border border-gold/25 bg-panel2 px-3 py-2 text-[12px] font-semibold text-gold/90 transition-colors hover:border-gold/50"
                  >
                    {showAllSuperArchivedLost ? "Свернуть не зашедшие" : `Показать не зашедшие · ещё ${superArchivedLostSplit.hiddenLost.length}`}
                  </button>
                )}
              </div>
            )}
            {openSuper.length > 0 && (
              <div className="mt-3 border-t border-line pt-2.5">
                <div className="mb-2 text-[12px] font-semibold">Открытые супер-экспрессы · {openSuper.length}</div>
                <div className="grid items-start gap-2 md:grid-cols-2 xl:grid-cols-3">
                  {openSuper.map((x) => <ExpressCard key={x.id} x={x} now={snap.now} />)}
                </div>
              </div>
            )}
          </Block>
        </div>

        {/* МЕТРИКИ КАЧЕСТВА */}
        <Block sub="Верификация модели" title="Brier · Log-Loss · CLV · бакеты кф">
          <div className="grid grid-cols-4 gap-2 rounded-xl bg-panel2 p-2.5">
            <Num k="Brier Score" v={metrics.brier != null ? metrics.brier.toFixed(3) : "—"} c="text-sky" />
            <Num k="Log-Loss" v={metrics.logLoss != null ? metrics.logLoss.toFixed(3) : "—"} />
            <Num k="Ср. Edge" v={metrics.avgEdge != null ? `+${metrics.avgEdge}%` : "—"} c="text-lime" />
            <Num
              k="Ср. CLV / EV"
              v={metrics.avgClv != null ? `${metrics.avgClv >= 0 ? "+" : ""}${metrics.avgClv}%` : metrics.avgEv != null ? `+${metrics.avgEv}%` : "—"}
              c="text-ok"
            />
          </div>
          {metrics.clvToday != null && (
            <p className="tnum mt-2 text-[12px] text-mut">
              Ср. CLV сегодня: <b className={metrics.clvToday >= 0 ? "text-ok" : "text-bad"}>{metrics.clvToday >= 0 ? "+" : ""}{metrics.clvToday}%</b>
              {metrics.clvToday >= 0 ? " — заходим раньше рынка" : " — рынок уходит от нас"}
            </p>
          )}

          <div className="mt-2.5 text-[12px] font-semibold">Точность по диапазонам коэффициентов</div>
          <div className="mt-1.5 space-y-1.5">
            {s.oddsBuckets.map((b) => (
              <div key={b.range} className="tnum flex items-center gap-2 rounded-lg bg-panel2 px-2.5 py-1.5 text-[12px]">
                <b className="w-[64px] shrink-0 sm:w-[74px]">{b.range}</b>
                <Bar won={b.won} n={b.n} />
                <span className="w-12 text-right text-mut2">{b.n ? `${b.won}/${b.n}` : "0/0"}</span>
                <b className="w-10 text-right text-fg">{b.acc != null ? `${b.acc}%` : "—"}</b>
                <span className={`w-12 shrink-0 text-right text-[11px] font-semibold sm:w-14 ${b.roi == null ? "text-mut2" : b.roi >= 0 ? "text-ok" : "text-bad"}`}>
                  {b.roi != null ? `${b.roi >= 0 ? "+" : ""}${b.roi}%` : "—"}
                </span>
              </div>
            ))}
          </div>

          <div className="mt-3 text-[12px] font-semibold">Калибровка: обещанный шанс → фактическая проходимость</div>
          <div className="mt-1.5 space-y-1.5">
            {s.calibration.map((b) => (
              <div key={b.range} className="tnum flex items-center gap-2 rounded-lg bg-panel2 px-2.5 py-1.5 text-[12px]">
                <b className="w-[62px] shrink-0">{b.range}</b>
                <span className="hidden w-[92px] shrink-0 text-mut2 sm:block">
                  обещал {b.promised != null ? `${b.promised}%` : "—"}
                </span>
                <Bar won={b.won} n={b.n} />
                <span className="w-12 text-right text-mut2">{b.n ? `${b.won}/${b.n}` : "0/0"}</span>
                <b className="w-10 text-right text-fg">{b.acc != null ? `${b.acc}%` : "—"}</b>
                <span
                  className={`w-[76px] shrink-0 text-right text-[11px] font-semibold sm:w-[104px] ${
                    b.verdict === "honest" ? "text-ok" : b.verdict === "few" ? "text-mut2" : "text-bad"
                  }`}
                >
                  {b.verdict === "honest" ? "честно" : b.verdict === "over" ? "завышает" : b.verdict === "under" ? "занижает" : "мало данных"}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-snug text-mut2">
            Если бакет «завышает», калибровка (Platt) снижает шансы таких прогнозов в будущих расчётах; если «занижает» — наоборот.
          </p>
        </Block>

        {/* ПОРОГИ И РЫНКИ */}
        <Block sub="Разрез по рынкам" title="Проходимость по типам ставок">
          <div className="space-y-2">
            {s.byMarket.map((x) => (
              <div key={x.market} className="tnum flex items-center gap-2 text-[12px]">
                <span className="w-[80px] shrink-0 text-mut sm:w-[98px]">{MN[x.market]}</span>
                <Bar won={x.won} n={x.n} />
                <span className="w-12 text-right text-mut2">{x.n ? `${x.won}/${x.n}` : "0/0"}</span>
                <b className="w-10 text-right">{x.n ? pct(x.won / x.n) : "—"}</b>
              </div>
            ))}
          </div>
        </Block>

        {/* ТОЧНОСТЬ ПО ВИДАМ СПОРТА */}
        {sports.length > 0 && (
          <Block sub="Дисциплины" title="Точность по видам спорта" hint={n >= 5 ? "прогнозы до старта" : "расчёт задним числом"}>
            <div className="space-y-2">
              {sports.map((x) => (
                <div key={x.name} className="tnum flex items-center gap-2 text-[12.5px]">
                  <span className="text-mut">
                    <CatIcon cat={x.cat as Cat} size={15} />
                  </span>
                  <span className="w-[76px] shrink-0 truncate sm:w-[88px]">{x.name}</span>
                  <Bar won={x.won} n={x.n} />
                  <span className="w-12 text-right text-mut2">
                    {x.won}/{x.n}
                  </span>
                  <b className="w-10 text-right">{pct(x.won / x.n)}</b>
                </div>
              ))}
            </div>
          </Block>
        )}

        {/* РЕШЕНИЯ САМООБУЧАЮЩЕГОСЯ АНАЛИТИКА */}
        <Block sub="Решения аналитика" title="Что внедрено в будущие прогнозы">
          <ul className="space-y-1.5 text-[12px] leading-relaxed text-mut">
            {s.lessons.map((l) => (
              <li key={l} className="flex gap-2">
                <span className="font-bold text-lime">✓</span>
                <span>{l}</span>
              </li>
            ))}
          </ul>
        </Block>
      </div>

      {archivedEx.length > 0 && (
        <Block sub="Вся история" title="Архив экспрессов" hint={`${archivedEx.length} в архиве`}>
          <div className="grid items-start gap-2 md:grid-cols-2 xl:grid-cols-3">
            {archivedEx
              .filter((x) => showAllArchivedLost || !archivedHiddenIds.has(x.id))
              .map((x) => (
                <ExpressCard key={x.id} x={x} now={snap.now} />
              ))}
          </div>
          {archivedLostSplit.hiddenLost.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllArchivedLost((v) => !v)}
              className="mt-2.5 w-full rounded-lg border border-line bg-panel2 px-3 py-2 text-[12px] font-semibold text-mut transition-colors hover:border-bad/40 hover:text-fg"
            >
              {showAllArchivedLost ? "Свернуть не зашедшие" : `Показать не зашедшие · ещё ${archivedLostSplit.hiddenLost.length}`}
            </button>
          )}
        </Block>
      )}

      {openEx.length > 0 && (
        <Block sub="Пока не рассчитаны" title="Открытые экспрессы" hint={`${openEx.length} ожидают расчёта`}>
          <div className="grid items-start gap-2 md:grid-cols-2 xl:grid-cols-3">
            {openEx.map((x) => (
              <ExpressCard key={x.id} x={x} now={snap.now} />
            ))}
          </div>
        </Block>
      )}

      {/* ПРОФЕССИОНАЛЬНЫЙ АНАЛИТИЧЕСКИЙ РАЗБОР ПРОМАХОВ */}
      <div className="mt-2">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-[0.08em] text-bad">Профессиональный аналитик · разбор ошибок</div>
            <h2 className="text-[16px] font-bold">Почему не зашло и что изменено в модели</h2>
          </div>
          <span className="text-[11.5px] text-mut2">что показал промах и что изменилось</span>
        </div>

        {s.misses.length > 0 ? (
          <>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {s.misses.slice(0, missShown).map((x) => (
              <Card key={x.key} className="p-3">
                <Link href={`/match/${encodeURIComponent(x.key)}`} prefetch={false} className="block">
                  <div className="flex items-center gap-2">
                    <Logo src={x.homeLogo} abbr={x.home} size={22} />
                    <Logo src={x.awayLogo} abbr={x.away} size={22} />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                      {x.home} — {x.away}
                    </span>
                    <b className="tnum rounded-md bg-bad/15 px-1.5 py-0.5 text-[12px] text-bad">{x.score}</b>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${TAG_STYLE[x.tag]}`}>{x.tagLabel}</span>
                    <span className="tnum text-mut">
                      {x.label} · {pct(x.p)}
                      {x.odds ? ` · кф ${x.odds.toFixed(2)}` : ""}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12px] leading-snug text-fg/90">{x.why}</p>
                  <p className="mt-1 text-[11.5px] font-medium text-lime/95">Решение в модель: {x.lesson}</p>
                </Link>
              </Card>
            ))}
          </div>
          {s.misses.length > missShown && (
            <button
              onClick={() => setMissShown((v) => v + 6)}
              className="mt-2 w-full rounded-xl border border-line bg-panel2 px-3 py-2 text-[12px] font-semibold text-fg hover:border-line2"
            >
              Показать ещё 6 из архива ({s.misses.length - missShown} осталось)
            </button>
          )}
          </>
        ) : (
          <Card className="p-4 text-[12.5px] text-mut">
            Промахов по текущему пулу пока нет. После первого незахода здесь появятся причина и то, что изменилось в модели.
          </Card>
        )}
      </div>

      <p className="mt-3 text-[11.5px] text-mut2">
        {s.pending} {plural(s.pending, "прогноз ждёт", "прогноза ждут", "прогнозов ждут")} завершения матча. Счёт банка (±5 000 ₽) и веса модели обновляются сразу после финального счёта.
      </p>
    </div>
  );
}
