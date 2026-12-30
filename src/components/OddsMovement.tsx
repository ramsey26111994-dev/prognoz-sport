"use client";

import { useId } from "react";
import type { FavoriteWinMovementInput } from "@/lib/oddsMovement";
import { getFavoriteWinMovement } from "@/lib/oddsMovement";

const COLORS = {
  down: "#fb7185",
  up: "#4ade80",
  flat: "#94a3b8",
} as const;

const TEXT = {
  down: "text-bad",
  up: "text-ok",
  flat: "text-mut",
} as const;

const BAG = {
  down: "border-bad/35 bg-bad/12 text-bad",
  up: "border-ok/35 bg-ok/12 text-ok",
  flat: "border-line bg-raise/60 text-mut",
} as const;

const fmt = (value: number) => value.toFixed(2);
const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;
const percent = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(1)}%`;

/**
 * Тёмный объёмный график только победы фаворита. Точки — реальные котировки;
 * промежуточные значения не выдумываются. Красный — падение, зелёный — рост.
 */
export function OddsMovement(props: FavoriteWinMovementInput) {
  const movement = getFavoriteWinMovement(props);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradientId = `odds-movement-${id}`;
  const glowId = `${gradientId}-glow`;
  const backgroundId = `${gradientId}-background`;
  if (!movement) return null;

  const values = movement.points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const coords = movement.points.map((point, index) => ({
    ...point,
    x: movement.points.length === 1 ? 190 : 48 + (index * 284) / (movement.points.length - 1),
    y: max === min ? 65 : 22 + ((max - point.value) / (max - min)) * 96,
  }));
  const line = coords.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  const first = coords[0];
  const last = coords[coords.length - 1];
  const area = coords.length > 1 ? `${line} L ${last.x} 118 L ${first.x} 118 Z` : undefined;
  const color = COLORS[movement.direction];
  const down = movement.direction === "down";
  const flat = movement.direction === "flat";
  const arrow = flat ? "→" : down ? "↓" : "↑";
  const deltaText = flat ? "0.00" : signed(movement.delta);
  const favorite = `${movement.outcome} (фаворит)`;
  const explanation = flat
    ? `Кф ${favorite} без движения`
    : down
      ? `График опустился · кф ${favorite} снизился на ${fmt(Math.abs(movement.delta))}`
      : `График поднялся в пользу ${favorite} · кф +${fmt(movement.delta)}`;
  const description = `${movement.outcome}: было ${fmt(movement.start)}, стало ${fmt(movement.current)}; ${explanation}`;

  return (
    <div
      className="odds-movement mt-3 overflow-hidden rounded-2xl border border-white/10 bg-[#05070a] shadow-[0_18px_50px_rgba(0,0,0,0.45)]"
      title={description}
    >
      <div className="flex items-start justify-between gap-2 px-3 pt-3">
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
            {flat ? "без движения" : `${percent(movement.deltaPercent)} · ${down ? "кф ↓" : "кф ↑"}`}
          </div>
        </div>
      </div>

      <div className="px-1.5 pt-1">
        <svg viewBox="0 0 360 140" className="h-[126px] w-full" role="img" aria-label={description}>
          <defs>
            <radialGradient id={backgroundId} cx="50%" cy="35%" r="75%">
              <stop offset="0%" stopColor={color} stopOpacity="0.13" />
              <stop offset="100%" stopColor="#05070a" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.3" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
            <filter id={glowId} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
          </defs>
          <rect width="360" height="140" rx="12" fill="#05070a" />
          <rect width="360" height="140" rx="12" fill={`url(#${backgroundId})`} />
          <path
            d="M48 22H332 M48 54H332 M48 86H332 M48 118H332 M48 22V118 M190 22V118 M332 22V118"
            stroke="rgba(255,255,255,0.07)"
            strokeWidth="1"
          />
          <text x="8" y="26" fill="#64748b" fontSize="9" fontFamily="inherit">{fmt(max)}</text>
          <text x="8" y="122" fill="#64748b" fontSize="9" fontFamily="inherit">{fmt(min)}</text>
          {area && <path d={area} fill={`url(#${gradientId})`} />}
          <path d={line} fill="none" stroke="#000" strokeWidth="8" opacity="0.7" transform="translate(0 4)" strokeLinecap="round" strokeLinejoin="round" />
          <path d={line} fill="none" stroke={color} strokeWidth="9" opacity="0.28" filter={`url(#${glowId})`} strokeLinecap="round" strokeLinejoin="round" />
          <path d={line} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <path d={line} fill="none" stroke="#fff" strokeOpacity="0.38" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
          {coords.map((point, index) => (
            <g key={`${point.label}-${index}`}>
              <title>{`${point.label}: ${fmt(point.value)}`}</title>
              <ellipse cx={point.x} cy={point.y + 5} rx="6" ry="2" fill="#000" opacity="0.65" />
              <circle cx={point.x} cy={point.y} r={index === coords.length - 1 ? 5 : 4.2} fill="#05070a" stroke={color} strokeWidth="2" />
              <circle cx={point.x} cy={point.y} r="1.8" fill={color} />
              <circle cx={point.x - 1} cy={point.y - 1} r="0.8" fill="#fff" opacity="0.8" />
            </g>
          ))}
        </svg>
      </div>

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
      <p className={`border-t border-white/5 px-3 py-2 text-[11px] font-semibold leading-snug ${TEXT[movement.direction]}`}>
        {explanation}
      </p>
    </div>
  );
}
