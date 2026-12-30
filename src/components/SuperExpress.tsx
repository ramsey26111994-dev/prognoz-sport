"use client";

import Link from "next/link";
import { useState } from "react";
import type { Express } from "@/lib/types";
import { isCurrentOrTomorrowDayExpress, isStalePendingExpress, isSuperExpress, sortExpressesForDisplay } from "@/lib/expressOrder";
import { useData } from "./data";
import { ExpressCard } from "./Express";
import { IconChevron, IconZap } from "./icons";

function SuperGroup({ title, description, cards, now, tone }: {
  title: string;
  description: string;
  cards: Express[];
  now: number;
  tone: "gold" | "bad";
}) {
  const relaxed = cards.some((card) => card.selectionStage === "confident-relaxed" || card.selectionStage === "luck-relaxed");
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
          Вечером соберём этот экспресс из пяти событий. Если уверенных недостаточно, планка будет снижена автоматически.
        </p>
      )}
    </div>
  );
}

/** Новогодний блок с двумя независимыми пятиногими экспрессами. */
export function SuperExpressBlock() {
  const { snap } = useData();
  const [open, setOpen] = useState(true);
  // Для старых кэшей без нового поля тоже находим super-карточки в общем списке.
  const source = snap.superExpress ?? (snap.express ?? []).filter(isSuperExpress);
  const list = sortExpressesForDisplay(
    source.filter((x) => isSuperExpress(x) && isCurrentOrTomorrowDayExpress(x, snap.now) && !isStalePendingExpress(x, snap.now)),
    snap.now,
  );
  const confident = list.filter((x) => x.kind === "super-confident");
  const luck = list.filter((x) => x.kind === "super-luck");
  return (
    <section aria-label="Супер экспресс на удачу" className="mb-4 overflow-hidden rounded-[14px] border border-gold/55 bg-gradient-to-br from-gold/[0.09] via-panel to-bad/[0.08] shadow-[0_0_18px_rgba(251,113,133,0.12)]">
      <button onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left">
        <span aria-hidden className="text-[17px] leading-none">❄</span>
        <IconZap size={16} className="shrink-0 text-gold" />
        <span className="min-w-0 flex-1">
          <span className="block bg-gradient-to-r from-gold via-bad to-lime bg-clip-text text-[13px] font-extrabold text-transparent">Супер экспресс на удачу</span>
          <span className="block text-[10.5px] text-mut2">2 экспресса · по 5 событий · вечером</span>
        </span>
        <span className="tnum shrink-0 text-[11px] font-bold text-gold">{list.length}</span>
        <IconChevron size={14} className={`shrink-0 text-mut2 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="border-t border-gold/20 p-2.5">
          <div className="grid items-start gap-2 lg:grid-cols-2">
            <SuperGroup title="Уверенный экспресс" description="5 событий · средний кф ног около 1,50" cards={confident} now={snap.now} tone="gold" />
            <SuperGroup title="Экспресс на удачу" description="5 событий · кф каждого события от 1,90" cards={luck} now={snap.now} tone="bad" />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] leading-relaxed text-mut2">
            <span>Сначала выбираем уверенные исходы; при нехватке планка опускается пошагово.</span>
            <Link href="/stats" className="shrink-0 font-semibold text-gold underline underline-offset-2">Статистика и архив →</Link>
          </div>
        </div>
      )}
    </section>
  );
}
