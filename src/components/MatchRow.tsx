"use client";

import Link from "next/link";
import { memo } from "react";
import type { Ev } from "@/lib/types";
import { coefText, fmtDay, fmtTime, pct } from "@/lib/format";
import { probTier } from "@/lib/http";
import { IconBookmark } from "./icons";
import { SportScoreAttribution } from "./SportScoreAttribution";
import { useData } from "./data";
import { warmEventDetails } from "./useEventDetails";
import { Card, CatIcon, Flag, LiveDot, Logo } from "./ui";

function TeamLine({
  name,
  logo,
  flag,
  country,
  abbr,
  win,
  rank,
}: {
  name: string;
  logo: string | null;
  flag?: string | null;
  country?: string | null;
  abbr: string;
  win: boolean;
  rank?: string | null;
}) {
  const showSeparateFlag = Boolean(flag && logo && flag !== logo);
  const title = <span className={`block truncate text-[13.5px] font-bold ${win ? "text-fg" : "text-fg/88"}`}>{name}</span>;
  if (!rank)
    return (
      <div className="flex min-w-0 items-center gap-2">
        <Logo src={logo ?? flag} abbr={abbr} size={28} />
        {showSeparateFlag && <Flag src={flag!} title={country} />}
        {title}
      </div>
    );
  // В теннисе флаг и рейтинг стоят под именем: в одну строку на телефоне имя не помещается
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Logo src={logo ?? flag} abbr={abbr} size={30} />
      <div className="min-w-0">
        {title}
        <div className="mt-0.5 flex items-center gap-1.5">
          {showSeparateFlag && <Flag src={flag!} title={country} />}
          <span className={`tnum truncate text-[11px] font-bold leading-none ${rank === "б/р" ? "text-mut2" : "text-sky"}`} title={rank === "б/р" ? "Без рейтинга" : "Место в мировом рейтинге"}>
            {rank === "б/р" ? "без рейтинга" : rank}
          </span>
        </div>
      </div>
    </div>
  );
}

/** «№123», для пары «№123/456»; у начинающих игроков места в рейтинге нет. */
export const rankText = (r?: (number | null)[]) => (!r?.length ? null : r.some((x) => x) ? `№${r.map((x) => x ?? "б/р").join("/")}` : "б/р");

/** Матч проанализирован уже после финального свистка: в банк и живую точность не идёт. */
const RETRO = <span className="font-normal text-mut2"> · задним числом</span>;

export const MatchRow = memo(function MatchRow({
  ev,
  date,
  standalone,
  result,
  live,
}: {
  ev: Ev;
  date?: boolean;
  standalone?: boolean;
  /** Крупная отметка «зашло / не зашло»: только во вкладке «Прошедшие» раздела «Спорт» */
  result?: boolean;
  /** Вкладка «В лайве»: индикатор обязательна даже при запаздывающем статусе pre. */
  live?: boolean;
}) {
  const { isSaved, toggle } = useData();
  const p = ev.pred;
  const on = isSaved(ev.key);
  const isLive = ev.state === "in" || (live === true && ev.state === "pre");
  const isPost = ev.state === "post";
  const hasActualScore = (isLive || isPost) && ev.hs != null && ev.as != null;
  const tier = probTier(p?.p ?? 0.56);
  const sportScoreUsed = ev.source === "SportScore" || Boolean(ev.fallbackNote?.includes("SportScore"));

  const verdict = result && isPost && p ? (p.status === "won" ? "won" : p.status === "lost" ? "lost" : null) : null;
  const refund = Boolean(result && isPost && p?.status === "void");
  const calcCaption = !p
    ? `Источник · ${ev.source}`
    : p.book
    ? `Расчёт модели · ${p.book} · ${ev.source}`
    : `Расчёт модели · ${ev.source}`;

  const content = (
    <div className={`relative ${standalone ? "" : "border-t border-line first:border-t-0"}`}>
      {refund && <div className="border-b border-line bg-raise/60 px-3 py-1.5 text-[12px] font-semibold text-mut">Возврат{ev.status && ev.status !== "Завершён" ? `: ${ev.status.toLowerCase()}` : ""}</div>}
      {verdict && (
        <div
          className={`flex items-center gap-2 border-b px-3 py-1.5 text-[12.5px] font-extrabold ${
            verdict === "won" ? "border-ok/30 bg-ok/15 text-ok" : "border-bad/30 bg-bad/15 text-bad"
          }`}
        >
          <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[12px] text-ink ${verdict === "won" ? "bg-ok" : "bg-bad"}`}>{verdict === "won" ? "✓" : "✗"}</span>
          {verdict === "won" ? "Прогноз зашёл" : "Прогноз не зашёл"}
        </div>
      )}
      {standalone && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 pr-10">
          <span className="text-mut">
            <CatIcon cat={ev.cat} size={15} />
          </span>
          <span className="truncate text-[13px] font-bold">{ev.league}</span>
          <span className="shrink-0 text-[11.5px] text-mut2">{ev.country}</span>
        </div>
      )}

      {/* prefetch={false} — массовый предзапрос забил бы внешние источники; прогреваем только по намерению (наведение/касание) */}
      <Link
        href={`/match/${encodeURIComponent(ev.key)}`}
        prefetch={false}
        onMouseEnter={() => warmEventDetails(ev.key)}
        onTouchStart={() => warmEventDetails(ev.key)}
        className="block px-3 py-3 hover:bg-white/[0.02]"
      >
        <div className="grid grid-cols-[44px_minmax(0,1fr)_96px] items-start gap-x-2.5 sm:grid-cols-[54px_minmax(0,1fr)_208px] sm:grid-rows-[auto_1fr]">
          {/* Левая колонка: время и статус */}
          <div className="pt-1 text-[11.5px] leading-snug sm:row-span-2">
            {isLive ? (
              <>
                <span className="flex items-center gap-1 font-extrabold text-bad">
                  <LiveDot /> LIVE
                </span>
                <span className="mt-0.5 block text-[10.5px] text-mut2">{ev.status || "Идёт"}</span>
              </>
            ) : (
              <>
                <span className="tnum block text-[13.5px] font-extrabold text-fg">{fmtTime(ev.ts)}</span>
                <span className="mt-0.5 block text-[10.5px] text-mut2">
                  {date || isPost ? fmtDay(ev.ts) : "МСК"}
                </span>
              </>
            )}
          </div>

          {/* Центральная колонка: команды с логотипами и флагами */}
          <div className="min-w-0 space-y-2 pt-0.5 sm:row-span-2">
            <TeamLine
              name={ev.home}
              logo={ev.homeLogo}
              flag={ev.homeFlag}
              country={ev.homeCountry}
              abbr={ev.homeAbbr}
              win={(ev.hs ?? 0) >= (ev.as ?? 0)}
              rank={rankText(ev.ranks?.h)}
            />
            <TeamLine
              name={ev.away}
              logo={ev.awayLogo}
              flag={ev.awayFlag}
              country={ev.awayCountry}
              abbr={ev.awayAbbr}
              win={(ev.as ?? 0) >= (ev.hs ?? 0)}
              rank={rankText(ev.ranks?.a)}
            />
          </div>

          {/* Счёт и ожидаемый счёт. На телефоне плашка прогноза уходит под команды во всю ширину, чтобы имена не обрезались */}
          <div className="min-w-0">
            <div className="flex flex-col items-end gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-mut2">
                {isLive ? "СЕЙЧАС" : "СЧЁТ"}
              </span>
              {hasActualScore ? (
                <b className={`tnum text-[15.5px] font-extrabold leading-none ${isLive ? "text-bad" : "text-fg"}`}>
                  {ev.hs}:{ev.as}
                </b>
              ) : (
                <b className="text-[14.5px] font-extrabold tracking-wide text-fg">VS</b>
              )}
            </div>

            <div className="mt-1 flex flex-col items-end gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-1">
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-mut2"><span className="sm:hidden">{p ? "МОДЕЛЬ" : "СЕРИЯ"}</span><span className="hidden sm:inline">{!p ? "СЕРИЯ" : p.retro ? "РАСЧЁТ МОДЕЛИ" : "ПРОГНОЗ ДО МАТЧА"}</span></span>
              <b className="tnum shrink-0 text-[14px] font-extrabold leading-none text-sky">
                {p?.score ? `${p.score[0]}:${p.score[1]}` : ev.bo ? `Bo${ev.bo}` : "—"}
              </b>
            </div>
          </div>

          <div className="col-span-3 min-w-0 sm:col-span-1 sm:col-start-3">
            {!p && (
              <div className="mt-1.5 rounded-xl border border-dashed border-line2 px-2.5 py-1.5 text-[11.5px] leading-snug text-mut">
                {ev.state === "pre" ? (ev.noCalc ? (ev.noCalcNote ?? "Нет данных для расчёта") : "Расчёт готовится") : "Прогноза до матча не было"}
              </div>
            )}
            {p && (
              <>
                <div className={`mt-1.5 rounded-xl border px-2.5 py-1.5 text-[11.5px] leading-snug ${tier.pillCls}`}>
                  <span className="font-bold">
                    <span className={`mr-1 ${tier.textCls}`}>★</span>
                    {p.label}
                    {p.updatedToday && (
                      <span className="ml-1.5 rounded bg-gold/15 px-1 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-gold">обновлён</span>
                    )}
                    {p.lowConf && (
                      <span className="ml-1.5 rounded bg-sky/15 px-1 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-sky">низкая уверенность</span>
                    )}
                  </span>
                  <span className="tnum font-extrabold">
                    {" · "}
                    <span className={tier.textCls}>{pct(p.p)}</span>
                    {coefText(p.odds, p.fair) && (
                      <>
                        {" · "}
                        {coefText(p.odds, p.fair)}
                        {p.odds == null && <span className="font-semibold text-mut2"> кф модели</span>}
                      </>
                    )}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between text-[10.5px]">
                  {verdict ? (
                    <span className="text-mut2">{p.retro ? "расчёт задним числом" : "прогноз до матча"}</span>
                  ) : p.status === "won" ? (
                    <span className="font-bold text-ok">✓ зашёл{p.retro && RETRO}</span>
                  ) : p.status === "lost" ? (
                    <span className="font-bold text-bad">✗ мимо{p.retro && RETRO}</span>
                  ) : p.status === "void" ? (
                    <span className="text-mut2">возврат</span>
                  ) : isLive ? (
                    <span className="font-medium text-sky">зафиксирован</span>
                  ) : (
                    <span className="text-mut2">до матча</span>
                  )}
                  <span className={`text-[10px] font-semibold ${p.uncertain ? "text-gold" : tier.textCls}`}>{p.uncertain ? "состав под вопросом" : tier.label.toLowerCase()}</span>
                </div>
              </>
            )}
          </div>
        </div>

      </Link>

      {/* Нижняя строка в потоке: подпись расчёта, отдых и избранное — кнопка не
          накладывается на счёт/цифры в лайве, как раньше при absolute-позиции */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 text-[11px] text-mut2">
        <span className="min-w-0 flex-1 truncate">{calcCaption}</span>
        {sportScoreUsed && <SportScoreAttribution compact />}
        {ev.rest && ev.rest.h != null && ev.rest.a != null && (
          <span className="tnum shrink-0 rounded bg-panel2 px-1.5 py-0.5 text-[10px] text-mut">
            отдых {ev.rest.h.toFixed(0)}д / {ev.rest.a.toFixed(0)}д
          </span>
        )}
        <button
          type="button"
          onClick={() => toggle(ev)}
          aria-pressed={on}
          aria-label={on ? "Убрать из сохранённого" : "Сохранить матч"}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
            on ? "text-gold" : "text-mut2 hover:text-fg"
          }`}
        >
          <IconBookmark size={14} filled={on} />
        </button>
      </div>
    </div>
  );

  return standalone ? <Card className={`overflow-hidden ${verdict === "won" ? "border-ok/35" : verdict === "lost" ? "border-bad/35" : ""}`}>{content}</Card> : content;
});
