"use client";

import Link from "next/link";
import { useState } from "react";
import type { Express } from "@/lib/types";
import { hasLostLeg, isCurrentOrTomorrowDayExpress, isStalePendingExpress, isSuperExpress, sortExpressesForDisplay } from "@/lib/expressOrder";
import { useData } from "./data";
import { ExpressCard } from "./Express";
import { IconChevron, IconZap } from "./icons";

function SuperGroup({ title, description, emptyText, cards, now, tone }: {
  title: string;
  description: string;
  emptyText: string;
  cards: Express[];
  now: number;
  tone: "gold" | "bad";
}) {
  const relaxed = cards.some((card) => card.selectionStage === "confident-relaxed");
  return (
    <div className={`min-w-0 rounded-xl border p-2.5 ${tone === "gold" ? "border-gold/25 bg-gold/[0.04]" : "border-bad/25 bg-bad/[0.04]"}`}>
      <div className="mb-2">
        <div className={`text-[12px] font-extrabold ${tone === "gold" ? "text-gold" : "text-bad"}`}>{title}</div>
        <div className="mt-0.5 text-[10.5px] leading-snug text-mut2">
          {relaxed ? "5 событий · пороги кф снижены автоматически" : description}
        </div>
      </div>
      {cards.length ? (
        <div className="space-y-2">
          {cards.map((card) => <ExpressCard key={card.id} x={card} now={now} />)}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-line px-2.5 py-3 text-[11px] leading-relaxed text-mut2">
          {emptyText}
        </p>
      )}
    </div>
  );
}

/** Два независимых супер-экспресса: confident — 5 ног, luck — 4–6. */
export function SuperExpressBlock() {
  const { snap } = useData();
  const [open, setOpen] = useState(false);
  // Для старых кэшей без нового поля тоже находим super-карточки в общем списке.
  const source = snap.superExpress ?? (snap.express ?? []).filter(isSuperExpress);
  const scheduled = sortExpressesForDisplay(
    source.filter((x) => isSuperExpress(x) && isCurrentOrTomorrowDayExpress(x, snap.now) && !isStalePendingExpress(x, snap.now)),
    snap.now,
  );
  // Хотя бы одна нога проиграла — экспрессу уже ничего не светит: сразу в архив
  // (страница статистики), с главной не показываем, не дожидаясь остальных ног.
  const list = scheduled.filter((x) => !hasLostLeg(x));
  const confidentScheduled = scheduled.filter((x) => x.kind === "super-confident").length;
  const luckScheduled = scheduled.filter((x) => x.kind === "super-luck").length;
  const confident = list.filter((x) => x.kind === "super-confident");
  const luck = list.filter((x) => x.kind === "super-luck");
  if (scheduled.length > 0 && list.length === 0) return null;
  return (
    <section aria-label="Супер экспресс на удачу" className="mb-4 overflow-hidden rounded-[14px] border border-gold/55 bg-gradient-to-br from-gold/[0.09] via-panel to-bad/[0.08] shadow-[0_0_18px_rgba(251,113,133,0.12)]">
      <button onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left">
        <span aria-hidden className="text-[17px] leading-none">❄</span>
        <IconZap size={16} className="shrink-0 text-gold" />
        <span className="min-w-0 flex-1">
          <span className="block bg-gradient-to-r from-gold via-bad to-lime bg-clip-text text-[13px] font-extrabold text-transparent">Супер экспресс на удачу</span>
          <span className="block text-[10.5px] text-mut2">2 экспресса · уверенный: 5, на удачу: 4–6 · вечером</span>
        </span>
        <span className="tnum shrink-0 text-[11px] font-bold text-gold">{list.length}</span>
        <IconChevron size={14} className={`shrink-0 text-mut2 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="border-t border-gold/20 p-2.5">
          <div className="grid items-start gap-2 lg:grid-cols-2">
            {(!confidentScheduled || confident.length > 0) && (
            <SuperGroup
              title="Уверенный экспресс"
              description="5 событий · средний кф ног около 1,50"
              emptyText="Вечером соберём этот экспресс из пяти событий. Если уверенных недостаточно, планка будет снижена автоматически."
              cards={confident}
              now={snap.now}
              tone="gold"
            />
            )}
            {(!luckScheduled || luck.length > 0) && (
            <SuperGroup
              title="Экспресс на удачу"
              description="4–6 событий · общий кф ≥ 8,00 · П1/П2, 1X/X2, ТБ/ТМ"
              emptyText="Вечером соберём 4–6 событий с общим кф от 8,00: П1/П2, 1X/X2, ТБ/ТМ и внутренние рекомендации."
              cards={luck}
              now={snap.now}
              tone="bad"
            />
            )}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] leading-relaxed text-mut2">
            <span>На удачу: 4–6 уникальных событий и общий кф не ниже 8,00; внутренние рекомендации учитываются.</span>
            <Link href="/stats" className="shrink-0 font-semibold text-gold underline underline-offset-2">Статистика и архив →</Link>
          </div>
        </div>
      )}
    </section>
  );
}
