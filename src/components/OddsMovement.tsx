"use client";

import { useId } from "react";
import type { OddsMovementPick } from "@/lib/oddsMovement";
import { getOddsMovement } from "@/lib/oddsMovement";
import { IconArrow } from "./icons";

const COLORS = {
  for: "#4ade80",
  against: "#fb7185",
  flat: "#77869b",
} as const;

const TEXT = {
  for: "text-ok",
  against: "text-bad",
  flat: "text-mut",
} as const;

/** Компактная визуализация доступной истории котировок без выдуманных промежуточных значений. */
export function OddsMovement({ pick, home, away }: { pick: OddsMovementPick; home: string; away: string }) {
  const movement = getOddsMovement(pick, home, away);
  const gradientId = `odds-movement-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (!movement) return null;

  const values = movement.points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const coords = movement.points.map((point, index) => ({
    ...point,
    x: movement.points.length === 1 ? 60 : 8 + (index * 104) / (movement.points.length - 1),
    y: max === min ? 18 : 27 - ((point.value - min) / (max - min)) * 20,
  }));
  const line = coords.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  const first = coords[0];
  const last = coords[coords.length - 1];
  const area = `${line} L ${last.x} 32 L ${first.x} 32 Z`;
  const color = COLORS[movement.direction];

  return (
    <div
      className="mt-2.5 rounded-xl border border-line bg-panel2 px-2.5 py-2"
      title={`${movement.outcome}: ${movement.startLabel} ${movement.start.toFixed(2)} → сейчас ${movement.current.toFixed(2)}`}
    >
      <div className="flex items-center gap-2.5">
        <svg
          viewBox="0 0 120 36"
          className="h-10 w-[76px] shrink-0"
          role="img"
          aria-label={`${movement.outcome}: коэффициент ${movement.start.toFixed(2)} → ${movement.current.toFixed(2)}, ${movement.directionLabel}`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.25" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          {coords.map((point, index) => (
            <circle key={`${point.label}-${index}`} cx={point.x} cy={point.y} r={index === coords.length - 1 ? 3 : 2.2} fill={color}>
              <title>{`${point.label}: ${point.value.toFixed(2)}`}</title>
            </circle>
          ))}
        </svg>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[9.5px] font-bold uppercase tracking-[0.08em] text-mut2">Движение кф</span>
            <span title={movement.directionLabel} className={`min-w-0 truncate text-[10px] font-bold ${TEXT[movement.direction]}`}>
              {movement.directionLabel}
            </span>
          </div>
          <div className="mt-0.5 truncate text-[11.5px] font-semibold text-fg" title={movement.outcome}>
            {movement.outcome}
          </div>
          <div className="tnum mt-0.5 flex items-center gap-1 text-[10.5px] text-mut">
            <span>{movement.startLabel} {movement.start.toFixed(2)}</span>
            <IconArrow size={11} className="shrink-0 text-mut2" />
            <span className="font-bold text-fg">сейчас {movement.current.toFixed(2)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
