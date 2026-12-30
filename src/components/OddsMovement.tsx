"use client";

import { useId } from "react";
import type { FavoriteWinMovementInput } from "@/lib/oddsMovement";
import { getFavoriteWinMovement } from "@/lib/oddsMovement";

const COLORS = {
  for: "#4ade80",
  against: "#fb7185",
  flat: "#94a3b8",
} as const;

const TEXT = {
  for: "text-ok",
  against: "text-bad",
  flat: "text-mut",
} as const;

const BAG = {
  for: "border-ok/35 bg-ok/12 text-ok",
  against: "border-bad/35 bg-bad/12 text-bad",
  flat: "border-line bg-raise/60 text-mut",
} as const;

const fmt = (value: number) => value.toFixed(2);
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;
const percent = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(1)}%`;

/**
 * Компактный график только победы фаворита. Точки — реальные котировки;
 * промежуточные значения не выдумываются. Снижение кф зелёное, рост красный.
 */
export function OddsMovement(props: FavoriteWinMovementInput) {
  const movement = getFavoriteWinMovement(props);
  const gradientId = `odds-movement-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (!movement) return null;

  const values = movement.points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const coords = movement.points.map((point, index) => ({
    ...point,
    x: movement.points.length === 1 ? 160 : 24 + (index * 272) / (movement.points.length - 1),
    y: max === min ? 36 : 10 + ((max - point.value) / (max - min)) * 48,
  }));
  const line = coords.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  const first = coords[0];
  const last = coords[coords.length - 1];
  const area = coords.length > 1 ? `${line} L ${last.x} 64 L ${first.x} 64 Z` : undefined;
  const color = COLORS[movement.direction];
  const down = movement.direction === "for";
  const flat = movement.direction === "flat";
  const arrow = flat ? "→" : down ? "↓" : "↑";
  const directionText = flat ? "без движения" : down ? "кф снизился" : "кф вырос";
  const deltaText = flat ? "0.00" : signed(movement.delta);
  const description = `${movement.outcome}: было ${fmt(movement.start)}, стало ${fmt(movement.current)}; ${directionText}, изменение ${deltaText}`;

  return (
    <div
      className="odds-movement mt-3 overflow-hidden rounded-2xl border border-line bg-panel2 shadow-sm"
      title={description}
    >
      <div className="flex items-start justify-between gap-2 px-3 pt-2.5">
        <div className="min-w-0">
          <div className="text-[9px] font-bold uppercase tracking-[0.1em] text-mut2">
            Фаворит · победа{props.overtime ? " с ОТ" : ""}
          </div>
          <div className="mt-1 break-words text-[13px] font-bold leading-snug text-fg">{movement.outcome}</div>
        </div>
        <div className="shrink-0 text-right">
          <div className={`tnum inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-extrabold ${BAG[movement.direction]}`}>
            <span>{deltaText}</span>
            <span aria-hidden="true">{arrow}</span>
          </div>
          <div className={`tnum mt-1 text-[9.5px] font-semibold ${TEXT[movement.direction]}`}>
            {flat ? directionText : `${percent(movement.deltaPercent)} · ${down ? "кф ↓" : "кф ↑"}`}
          </div>
        </div>
      </div>

      <svg
        viewBox="0 0 320 72"
        className="mt-1 h-[68px] w-full"
        role="img"
        aria-label={description}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d="M24 12H296 M24 36H296 M24 60H296" stroke="rgba(255,255,255,0.055)" strokeWidth="1" />
        {area && <path d={area} fill={`url(#${gradientId})`} />}
        <path
          d={line}
          fill="none"
          stroke={color}
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ filter: `drop-shadow(0 0 4px ${color}55)` }}
        />
        {coords.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <title>{`${point.label}: ${fmt(point.value)}`}</title>
            <circle cx={point.x} cy={point.y} r={index === coords.length - 1 ? 4.5 : 3.8} fill="#0d1218" stroke={color} strokeWidth="2" />
            <circle cx={point.x} cy={point.y} r="1.6" fill={color} />
          </g>
        ))}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 pb-2.5 text-[11px]">
        <span className="tnum text-mut" title={movement.startLabel}>
          было <b className="text-fg">{fmt(movement.start)}</b>
        </span>
        <span className="tnum text-mut">
          стало <b className={TEXT[movement.direction]}>{fmt(movement.current)}</b>
        </span>
        {movement.probability != null && (
          <span className="tnum text-mut2">
            оценка <b className="text-fg">{Math.round(movement.probability * 100)}%</b>
          </span>
        )}
        <span className="ml-auto truncate text-[10px] text-mut2" title={movement.book ?? undefined}>
          {movement.startLabel}{movement.book ? ` · ${movement.book}` : ""}
        </span>
      </div>
    </div>
  );
}
