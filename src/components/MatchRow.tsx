"use client";

import Link from "next/link";
import { memo } from "react";
import type { Ev } from "@/lib/types";
import { fmtDay, fmtTime, pct } from "@/lib/format";
import { probTier } from "@/lib/http";
import { IconBookmark } from "./icons";
import { useData } from "./data";
import { Card, CatIcon, Flag, LiveDot, Logo } from "./ui";

function TeamLine({
  name,
  logo,
  flag,
  country,
  abbr,
  win,
}: {
  name: string;
  logo: string | null;
  flag?: string | null;
  country?: string | null;
  abbr: string;
  win: boolean;
}) {
  const showSeparateFlag = Boolean(flag && logo && flag !== logo);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Logo src={logo ?? flag} abbr={abbr} size={28} />
      {showSeparateFlag && <Flag src={flag!} title={country} />}
      <span className={`truncate text-[13.5px] font-bold ${win ? "text-fg" : "text-fg/88"}`}>{name}</span>
    </div>
  );
}

/** Матч проанализирован уже после финального свистка: в банк и живую точность не идёт. */
const RETRO = <span className="font-normal text-mut2"> · задним числом</span>;

export const MatchRow = memo(function MatchRow({
  ev,
  date,
  standalone,
}: {
  ev: Ev;
  date?: boolean;
  standalone?: boolean;
}) {
  const { isSaved, toggle } = useData();
  const p = ev.pred;
  const on = isSaved(ev.key);
  const isLive = ev.state === "in";
  const isPost = ev.state === "post";
  const hasActualScore = (isLive || isPost) && ev.hs != null && ev.as != null;
  const tier = probTier(p?.p ?? 0.56);

  const calcCaption = !p
    ? `Источник · ${ev.calcSource ?? ev.source}`
    : p.book
    ? `Расчёт модели · ${p.book} · ${ev.calcSource ?? ev.source}`
    : `Расчёт модели · ${ev.calcSource ?? ev.source}`;

  const content = (
    <div className={`relative ${standalone ? "" : "border-t border-line first:border-t-0"}`}>
      {standalone && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2 pr-10">
          <span className="text-mut">
            <CatIcon cat={ev.cat} size={15} />
          </span>
          <span className="truncate text-[13px] font-bold">{ev.league}</span>
          <span className="shrink-0 text-[11.5px] text-mut2">{ev.country}</span>
        </div>
      )}

      <Link href={`/match/${encodeURIComponent(ev.key)}`} prefetch={false} className="block px-3 py-3 hover:bg-white/[0.02]">
        <div className="grid grid-cols-[46px_minmax(0,1fr)_154px] items-start gap-2.5 sm:grid-cols-[54px_minmax(0,1fr)_208px]">
          {/* Левая колонка: время и статус */}
          <div className="pt-1 text-[11.5px] leading-snug">
            {isLive ? (
              <>
                <span className="flex items-center gap-1 font-extrabold text-bad">
                  <LiveDot /> LIVE
                </span>
                <span className="mt-0.5 block text-[10.5px] text-mut2">{ev.status}</span>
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
          <div className="min-w-0 space-y-2 pt-0.5">
            <TeamLine
              name={ev.home}
              logo={ev.homeLogo}
              flag={ev.homeFlag}
              country={ev.homeCountry}
              abbr={ev.homeAbbr}
              win={(ev.hs ?? 0) >= (ev.as ?? 0)}
            />
            <TeamLine
              name={ev.away}
              logo={ev.awayLogo}
              flag={ev.awayFlag}
              country={ev.awayCountry}
              abbr={ev.awayAbbr}
              win={(ev.as ?? 0) >= (ev.hs ?? 0)}
            />
          </div>

          {/* Правая колонка: СЧЁТ VS, ПРОГНОЗ ДО МАТЧА, подсвеченная плашка со звездой и статус */}
          <div className={`min-w-0 ${standalone ? "" : "pr-5"}`}>
            <div className="flex items-baseline justify-between gap-1">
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

            <div className="mt-1 flex items-baseline justify-between gap-1">
              <span className="truncate text-[9.5px] font-bold uppercase tracking-wider text-mut2">{p?.retro ? "РАСЧЁТ МОДЕЛИ" : "ПРОГНОЗ ДО МАТЧА"}</span>
              <b className="tnum shrink-0 text-[14px] font-extrabold leading-none text-sky">
                {p?.score ? `${p.score[0]}:${p.score[1]}` : ev.bo ? `Bo${ev.bo}` : "—"}
              </b>
            </div>

            {!p && (
              <div className="mt-1.5 rounded-xl border border-dashed border-line2 px-2.5 py-1.5 text-[11.5px] leading-snug text-mut">
                {ev.state === "pre" ? "Расчёт готовится" : "Прогноза до матча не было"}
              </div>
            )}
            {p && (
              <>
                <div className={`mt-1.5 rounded-xl border px-2.5 py-1.5 text-[11.5px] leading-snug ${tier.pillCls}`}>
                  <span className="font-bold">
                    <span className={`mr-1 ${tier.textCls}`}>★</span>
                    {p.label}
                  </span>
                  <span className="tnum font-extrabold">
                    {" · "}
                    <span className={tier.textCls}>{pct(p.p)}</span>
                    {" · "}
                    {(p.odds ?? p.fair).toFixed(2)}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between text-[10.5px]">
                  {p.status === "won" ? (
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
                  <span className={`text-[10px] font-semibold ${tier.textCls}`}>{tier.label.toLowerCase()}</span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Нижняя подпись расчёта модели (как на референсе) + краткий индикатор отдыха */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-mut2">
          <span className="truncate">{calcCaption}</span>
          {ev.rest && ev.rest.h != null && ev.rest.a != null && (
            <span className="tnum shrink-0 rounded bg-panel2 px-1.5 py-0.5 text-[10px] text-mut">
              отдых {ev.rest.h.toFixed(0)}д / {ev.rest.a.toFixed(0)}д
            </span>
          )}
        </div>
      </Link>

      <button
        type="button"
        onClick={() => toggle(ev)}
        aria-pressed={on}
        aria-label={on ? "Убрать из сохранённого" : "Сохранить матч"}
        className={`absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-lg ${
          on ? "text-gold" : "text-mut2 hover:text-fg"
        }`}
      >
        <IconBookmark size={14} filled={on} />
      </button>
    </div>
  );

  return standalone ? <Card className="overflow-hidden">{content}</Card> : content;
});
