"use client";

import type { FavoriteWinMovementInput, OddsComparisonSide } from "@/lib/oddsMovement";
import { getOddsComparison } from "@/lib/oddsMovement";
import { Logo, Photo } from "./ui";

const fmt = (value: number) => value.toFixed(2);
const percentChange = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(1)}%`;

export type OddsMovementProps = FavoriteWinMovementInput & {
  homeLogo?: string | null;
  awayLogo?: string | null;
  homeAbbr?: string;
  awayAbbr?: string;
  /** Для тенниса это фото игрока; для клубов можно оставить null. */
  homePhoto?: string | null;
  awayPhoto?: string | null;
  tennis?: boolean;
};

function MovementSide({
  movement,
  name,
  logo,
  photo,
  abbr,
  tennis,
  overtime,
  align,
}: {
  movement: OddsComparisonSide;
  name: string;
  logo?: string | null;
  photo?: string | null;
  abbr: string;
  tennis: boolean;
  overtime: boolean;
  align: "left" | "right";
}) {
  const current = movement.current;
  const start = movement.start;
  const hasStart = start != null;
  const direction = hasStart ? movement.direction : "flat";
  const tone = direction === "up" ? "up" : direction === "down" ? "down" : "flat";
  const textClass = tone === "up" ? "text-ok" : tone === "down" ? "text-bad" : "text-mut";
  const badgeClass =
    tone === "up"
      ? "border-ok/35 bg-ok/12 text-ok"
      : tone === "down"
        ? "border-bad/35 bg-bad/12 text-bad"
        : "border-line bg-raise/60 text-mut";
  const arrow = !hasStart ? "—" : direction === "up" ? "↗" : direction === "down" ? "↘" : "→";
  const change = !hasStart || movement.deltaPercent == null ? "нет открытия" : percentChange(movement.deltaPercent);
  const startLabel = start == null ? "открытие недоступно" : `было ${fmt(start)}`;
  const rangeLabel = start == null ? "только текущая линия" : `${fmt(start)} → ${fmt(current)}`;
  const description = `${name}: сейчас ${fmt(current)}; ${startLabel}; ${change}`;

  return (
    <div className={`min-w-0 ${align === "right" ? "text-right" : ""}`} aria-label={description}>
      <div className={`flex items-start gap-2 ${align === "right" ? "flex-row-reverse" : ""}`}>
        <div className="shrink-0">
          {tennis ? (
            <Photo src={photo ?? null} name={name} size={56} />
          ) : (
            <Logo src={logo} abbr={abbr} size={56} />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] font-bold uppercase tracking-[0.08em] text-mut2">
            П{movement.side} · {overtime ? "с ОТ" : "победа"}
          </div>
          <div className="truncate text-[13px] font-bold leading-tight text-fg" title={name}>
            {name}
          </div>
          <div className="tnum mt-1 text-[26px] font-extrabold leading-none text-fg">{fmt(current)}</div>
          <div className="tnum mt-1 text-[10px] text-mut">{startLabel}</div>
        </div>
      </div>
      <div
        className={`mt-2 inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-extrabold ${badgeClass}`}
        title="Изменение коэффициента от открытия"
      >
        <span aria-hidden="true">{arrow}</span>
        <span className={`tnum ${textClass}`}>{change}</span>
      </div>
      <div className="tnum mt-1 text-[10px] text-mut2">{rangeLabel}</div>
    </div>
  );
}

/**
 * Компактное сравнение двух участников вместо графика. Для клубов используются
 * их эмблемы, для тенниса — фото игроков. Все значения берутся из одной линии;
 * отсутствие открытия не заполняется выдуманными точками.
 */
export function OddsMovement(props: OddsMovementProps) {
  const comparison = getOddsComparison({ odds: props.odds, line: props.line, book: props.pick.book });
  if (!comparison) return null;

  const homeAbbr = props.homeAbbr ?? props.home.slice(0, 3).toUpperCase();
  const awayAbbr = props.awayAbbr ?? props.away.slice(0, 3).toUpperCase();
  const description = `${props.home}: ${fmt(comparison.home.current)}${comparison.home.start == null ? "" : `, было ${fmt(comparison.home.start)}`}; ${props.away}: ${fmt(comparison.away.current)}${comparison.away.start == null ? "" : `, было ${fmt(comparison.away.start)}`}`;

  return (
    <div
      className="odds-movement mt-3 overflow-hidden rounded-2xl border border-white/10 bg-[#05070a] shadow-[0_18px_50px_rgba(0,0,0,0.45)]"
      title={description}
    >
      <div className="relative px-3 py-3">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            backgroundImage:
              "linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px)",
            backgroundSize: "48px 40px",
          }}
        />
        <div aria-hidden="true" className="pointer-events-none absolute -left-12 top-0 h-44 w-1/2 rounded-full bg-ok/10 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -right-12 bottom-0 h-44 w-1/2 rounded-full bg-bad/10 blur-3xl" />

        <div className="relative grid grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)] items-center gap-2">
          <MovementSide
            movement={comparison.home}
            name={props.home}
            logo={props.homeLogo}
            photo={props.homePhoto}
            abbr={homeAbbr}
            tennis={props.tennis ?? false}
            overtime={comparison.overtime}
            align="left"
          />
          <div className="flex h-7 w-7 items-center justify-center rounded-full border border-line bg-panel2 text-[11px] font-bold text-mut" aria-hidden="true">
            Δ
          </div>
          <MovementSide
            movement={comparison.away}
            name={props.away}
            logo={props.awayLogo}
            photo={props.awayPhoto}
            abbr={awayAbbr}
            tennis={props.tennis ?? false}
            overtime={comparison.overtime}
            align="right"
          />
        </div>

        <div className="relative mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/5 pt-2 text-[10px] text-mut2">
          <span>
            {comparison.book} · {comparison.overtime ? "победа с ОТ" : "победа"}
          </span>
          <span className="ml-auto">открытие → сейчас</span>
        </div>
        <p className="relative mt-1 text-[9.5px] leading-snug text-mut2">
          Зелёный ↗ — рост кф · красный ↘ — снижение кф
        </p>
      </div>
    </div>
  );
}
