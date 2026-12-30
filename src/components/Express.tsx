"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Express, ExpressLeg } from "@/lib/types";
import { isCurrentOrTomorrowDayExpress, isStalePendingExpress, isSuperExpress, sortExpressesForDisplay, sortExpressLegsByLostLeg } from "@/lib/expressOrder";
import { fmtDay, fmtTime, pct } from "@/lib/format";
import { useData } from "./data";
import { IconChevron, IconZap } from "./icons";
import { Card, CatIcon, Logo } from "./ui";

const MARK = {
  won: ["✓", "bg-ok/18 text-ok"],
  lost: ["✗", "bg-bad/18 text-bad"],
  void: ["↺", "bg-raise text-mut"],
  pending: ["·", "bg-raise text-mut2"],
} as const;

function Leg({ l }: { l: ExpressLeg }) {
  const [sign, cls] = MARK[l.status];
  return (
    <Link href={`/match/${encodeURIComponent(l.key)}`} prefetch={false} className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 hover:bg-white/[0.03]">
      <span aria-hidden className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold ${cls}`}>
        {l.status === "pending" ? <CatIcon cat={l.cat} size={12} /> : sign}
      </span>
      <span className="flex shrink-0 -space-x-1.5">
        <Logo src={l.homeLogo} abbr={l.home} size={20} />
        <Logo src={l.awayLogo} abbr={l.away} size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-semibold leading-snug">{l.label}</span>
        <span className="block truncate text-[10.5px] text-mut2">
          {fmtDay(l.ts)} {fmtTime(l.ts)} · {l.home} — {l.away}
          {l.score ? ` · ${l.score}` : ""}
        </span>
        {l.status === "won" && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-ok/18 px-1.5 py-px text-[10px] font-extrabold text-ok">✓ зашло</span>
        )}
        {l.status === "lost" && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-bad/18 px-1.5 py-px text-[10px] font-extrabold text-bad">✗ не зашло</span>
        )}
        {l.status === "void" && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-raise px-1.5 py-px text-[10px] font-extrabold text-mut">↺ возврат</span>
        )}
      </span>
      <span className="tnum shrink-0 text-right">
        <b className="block text-[12px]">{l.odds.toFixed(2)}</b>
        <span className="block text-[10px] text-mut2">{l.real ? pct(l.p) : `${pct(l.p)} · модель`}</span>
      </span>
    </Link>
  );
}

export function ExpressCard({ x, now, n }: { x: Express; now: number; n?: number }) {
  const started = x.legs.some((l) => l.ts <= now);
  const legs = sortExpressLegsByLostLeg(x.legs);
  const firstLeg = x.legs[0];
  const superKind = x.kind === "super-confident" || x.kind === "super-luck";
  const confident = x.kind === "super-confident";
  const averageOdds = x.legs.length ? x.legs.reduce((sum, leg) => sum + leg.odds, 0) / x.legs.length : 0;
  const minimumOdds = x.legs.length ? Math.min(...x.legs.map((leg) => leg.odds)) : 0;
  const tone = x.status === "won" ? "border-ok/45" : x.status === "lost" ? "border-bad/40" : superKind ? "border-gold/45" : "border-line";
  const title = superKind
    ? confident ? "❄ Супер · Уверенный" : "✦ Супер · На удачу"
    : n ? `Экспресс ${n}` : `Экспресс от ${fmtDay(x.createdAt)}`;
  const allLabel = x.legs.length === 3 ? "Зайдут все три" : x.legs.length ? `Зайдут все ${x.legs.length}` : "Состав формируется";
  const fallback = Boolean(x.selectionStage && x.selectionStage !== "confident" && x.selectionStage !== "luck");
  return (
    <div data-express-kind={x.kind ?? "daily"} className={`overflow-hidden rounded-xl border bg-panel2 ${superKind ? "bg-gradient-to-br from-gold/[0.08] via-panel2 to-bad/[0.06]" : ""} ${tone}`}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-1.5">
        <b className={`text-[12px] ${superKind ? "text-gold" : ""}`}>{title}</b>
        {x.status === "won" ? (
          <span className="rounded-full bg-ok/18 px-2 py-0.5 text-[11px] font-bold text-ok">✓ зашёл</span>
        ) : x.status === "lost" ? (
          <span className="rounded-full bg-bad/18 px-2 py-0.5 text-[11px] font-bold text-bad">✗ не зашёл</span>
        ) : x.status === "void" ? (
          <span className="rounded-full bg-raise px-2 py-0.5 text-[11px] font-bold text-mut">возврат</span>
        ) : (
          <span className="text-[11px] text-mut">
            {started
              ? `в игре${x.legs.some((l) => l.status !== "pending") ? ` · зашло ${x.legs.filter((l) => l.status === "won").length} из ${x.legs.filter((l) => l.status !== "pending").length}` : ""}`
              : `старт в ${firstLeg ? fmtTime(firstLeg.ts) : "—"}`}
          </span>
        )}
      </div>
      <div className="p-1">
        {legs.map((l) => (
          <Leg key={l.key} l={l} />
        ))}
      </div>
      <div className="tnum flex items-center justify-between gap-2 border-t border-line px-2.5 py-1.5 text-[12px] text-mut">
        <span>{allLabel}: {pct(x.p)}</span>
        <b className="text-lime">кф {x.odds.toFixed(2)}</b>
      </div>
      {superKind && (
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-gold/15 px-2.5 py-1.5 text-[10.5px] text-mut2">
          <span>{confident ? `средний кф ног ≈ ${averageOdds.toFixed(2).replace(".", ",")}` : `минимум кф ноги ≥ ${minimumOdds.toFixed(2).replace(".", ",")}`}</span>
          <span className={fallback ? "font-semibold text-gold" : ""}>{fallback ? "планка снижена автоматически" : confident ? "уверенный подбор" : "подбор на удачу"}</span>
        </div>
      )}
      {x.analysis?.map((a) => (
        <div key={a.key} className="border-t border-line px-2.5 py-2 text-[11.5px] leading-snug">
          <div className="font-semibold text-bad">
            {a.label}: {a.tag}
          </div>
          <p className="mt-0.5 text-mut">{a.why}</p>
          <p className="mt-0.5 text-lime/95">{a.lesson}</p>
        </div>
      ))}
    </div>
  );
}

/** Экспрессы дня на главной: открытые сверху, рассчитанные за сутки ниже. */
export function ExpressBlock() {
  const { snap } = useData();
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const ref = useRef<HTMLElement>(null);
  // Подпись «(нажми)» над плашкой — тот же переключатель, что и клик по плашке
  const flip = () => {
    const next = !openRef.current;
    openRef.current = next;
    setOpen(next);
    if (next) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  useEffect(() => {
    const toggle = () => flip();
    window.addEventListener("prognoz:toggle-expresses", toggle);
    return () => window.removeEventListener("prognoz:toggle-expresses", toggle);
  }, []);
  // Показываем текущий и завтрашний МСК-день; старый pending не должен скрыть новые карточки.
  const list = sortExpressesForDisplay(
    (snap.express ?? []).filter((x) => !isSuperExpress(x) && isCurrentOrTomorrowDayExpress(x, snap.now) && !isStalePendingExpress(x, snap.now)),
    snap.now,
  );
  const going = list.filter((x) => x.status === "pending");
  const done = list.filter((x) => x.status !== "pending");
  const won = done.filter((x) => x.status === "won").length;
  return (
    <section ref={ref} className="mb-4 overflow-hidden rounded-[14px] border border-gold/60 bg-panel shadow-[0_0_14px_rgba(251,191,36,0.16)]">
      <button onClick={flip} aria-expanded={open} className="flex h-11 w-full items-center gap-2 px-3 text-left">
        <IconZap size={16} className="shrink-0 text-gold" />
        <span className="text-[13px] font-semibold">Экспрессы дня</span>
        <span className="truncate text-[11px] text-mut2">по 3 события</span>
        <span className="tnum ml-auto shrink-0 text-[12px] text-mut">
          {going.length}
          {done.length > 0 && ` · зашло ${won} из ${done.length}`}
        </span>
        <IconChevron size={14} className={`shrink-0 text-mut2 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="border-t border-line p-3">
          {!list.length && <p className="text-[12px] text-mut">Экспрессы собираются: ждём, пока модель посчитает ближайшие матчи.</p>}
          <div className="grid items-start gap-2 md:grid-cols-3">
            {going.map((x, i) => (
              <ExpressCard key={x.id} x={x} now={snap.now} n={i + 1} />
            ))}
          </div>
          {done.length > 0 && (
            <>
              <div className="mb-2 mt-3 text-[12px] font-semibold text-mut">Завершились за сутки</div>
              <div className="grid items-start gap-2 md:grid-cols-3">
                {done.slice(0, 6).map((x) => (
                  <ExpressCard key={x.id} x={x} now={snap.now} />
                ))}
              </div>
            </>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-mut2">
            Состав и коэффициенты фиксируются при создании. Если подходящих трёх матчей нет, новый экспресс не публикуем.
          </p>
        </div>
      )}
    </section>
  );
}
