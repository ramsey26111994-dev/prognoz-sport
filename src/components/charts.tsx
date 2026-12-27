"use client";

import { useId } from "react";
import type { Game } from "@/lib/types";
import { fmtDay, pct } from "@/lib/format";
import { gameResult, recentGames } from "@/lib/game";
import { Logo } from "./ui";

export interface Side {
  name: string;
  logo: string | null;
  abbr: string;
}
export const HOME = "var(--color-home)";
export const AWAY = "var(--color-away)";
const R = { W: ["В", "bg-ok/20 text-ok"], D: ["Н", "bg-gold/20 text-gold"], L: ["П", "bg-bad/20 text-bad"] } as const;

/** Вероятности исходов: сегменты с логотипами команд. */
export function Outcome({ p, home, away }: { p: { h: number; d: number | null; a: number }; home: Side; away: Side }) {
  const sum = p.h + (p.d ?? 0) + p.a;
  const seg = [
    { v: p.h / sum, c: HOME, s: home, t: "П1" },
    ...(p.d != null ? [{ v: p.d / sum, c: "#64748b", s: null, t: "Ничья" }] : []),
    { v: p.a / sum, c: AWAY, s: away, t: "П2" },
  ];
  return (
    <div>
      <div className="mb-2 flex items-end justify-between">
        {seg.map((x) => (
          <div key={x.t} className="flex items-center gap-2">
            {x.s && <Logo src={x.s.logo} abbr={x.s.abbr} size={26} />}
            <div>
              <div className="tnum text-[20px] font-bold leading-none" style={{ color: x.s ? x.c : undefined }}>{pct(x.v)}</div>
              <div className="mt-0.5 text-[11px] text-mut2">{x.t}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
        {seg.map((x) => <div key={x.t} style={{ width: `${x.v * 100}%`, background: x.c }} />)}
      </div>
    </div>
  );
}

/** Матч за матчем: вверх — забито, вниз — пропущено, снизу логотип соперника. */
export function FormBars({ games, side, color }: { games: Game[]; side: Side; color: string }) {
  const all = recentGames(games, 10);
  const g = all.slice(0, 8).reverse();
  if (!g.length) return null;
  const vals = g.flatMap((x) => [x.gf, x.ga]);
  const max = Math.max(1, ...vals);
  // в баскетболе счёт большой: отрезаем общую часть, чтобы разница была видна
  const floor = max > 40 ? Math.min(...vals) * 0.8 : 0;
  const h = (v: number) => Math.max(3, ((v - floor) / (max - floor)) * 40);
  const w = all.filter((x) => gameResult(x) === "W").length;
  return (
    <div>
      <div className="mb-1 flex items-center gap-2 text-[12px]">
        <Logo src={side.logo} abbr={side.abbr} size={20} />
        <span className="min-w-0 flex-1 truncate font-semibold">{side.name}</span>
        <span className="tnum text-mut2">побед {w} из {all.length}</span>
      </div>
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${g.length}, minmax(0,1fr))` }}>
        {g.map((x) => (
          <div key={x.id} title={`${fmtDay(x.ts)} · ${x.home ? "дома" : "в гостях"} · ${x.opp} ${x.gf}:${x.ga}`} className="flex flex-col items-center">
            <div className="flex h-[54px] w-full flex-col items-center justify-end">
              <span className="tnum text-[10px] font-semibold leading-none text-mut">{x.gf}</span>
              <span className="mt-0.5 w-[62%] max-w-6 rounded-t-[4px]" style={{ height: h(x.gf), background: color }} />
            </div>
            <div className="flex h-[58px] w-full flex-col items-center border-t border-line2">
              <span className="w-[62%] max-w-6 rounded-b-[4px] bg-slate-600" style={{ height: h(x.ga) }} />
              <span className="tnum mt-0.5 text-[10px] leading-none text-mut2">{x.ga}</span>
            </div>
            <span className={`mb-1 flex h-4 w-4 items-center justify-center rounded text-[9.5px] font-bold ${R[gameResult(x)][1]}`}>{R[gameResult(x)][0]}</span>
            <Logo src={x.oppLogo} abbr={x.opp} size={18} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Зеркальные полосы сравнения. */
export function Compare({ rows }: { rows: { label: string; h: string; a: string; hv: number; av: number }[] }) {
  return (
    <div className="space-y-2.5">
      {rows.map((r) => {
        const m = Math.max(r.hv, r.av) || 1;
        return (
          <div key={r.label}>
            <div className="tnum flex items-baseline justify-between text-[12.5px]">
              <b>{r.h}</b>
              <span className="px-2 text-center text-[11.5px] text-mut2">{r.label}</span>
              <b>{r.a}</b>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-1">
              <div className="flex h-1.5 justify-end overflow-hidden rounded-full bg-raise"><div className="rounded-full" style={{ width: `${(r.hv / m) * 100}%`, background: HOME }} /></div>
              <div className="h-1.5 overflow-hidden rounded-full bg-raise"><div className="h-full rounded-full" style={{ width: `${(r.av / m) * 100}%`, background: AWAY }} /></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Карта вероятных счетов по модели Пуассона. */
export function ScoreMap({ m, home, away }: { m: number[][]; home: Side; away: Side }) {
  const max = Math.max(...m.flat());
  return (
    <div className="grid grid-cols-[26px_repeat(6,minmax(0,1fr))] gap-1 text-center">
      <span />
      {[0, 1, 2, 3, 4, 5].map((a) => (
        <span key={a} className="tnum flex items-center justify-center gap-1 text-[11px] text-mut2">
          {a === 0 && <Logo src={away.logo} abbr={away.abbr} size={14} />}
          {a}
        </span>
      ))}
      {m.map((r, h) => [
        <span key={`h${h}`} className="tnum flex flex-col items-center justify-center text-[11px] text-mut2">
          {h === 0 && <Logo src={home.logo} abbr={home.abbr} size={14} />}
          {h}
        </span>,
        ...r.map((p, a) => (
          <span key={`${h}-${a}`} title={`${h}:${a}`} className="tnum flex h-8 items-center justify-center rounded-md text-[11px] font-semibold" style={{ background: `color-mix(in srgb, var(--color-lime) ${Math.round((p / max) * 85)}%, var(--color-panel2))`, color: p / max > 0.55 ? "#0a0e12" : "var(--color-mut)" }}>
            {(p * 100).toFixed(p < 0.0995 ? 1 : 0).replace(".", ",")}
          </span>
        )),
      ])}
    </div>
  );
}

/** Линия с заливкой: банк. */
export function Area({ data, base, height = 120 }: { data: number[]; base: number; height?: number }) {
  const id = useId();
  const d = data.length > 1 ? data : [base, base];
  const pad = Math.max(10_000, (Math.max(...d) - Math.min(...d)) * 0.15);
  const [lo, hi] = [Math.min(base, ...d) - pad, Math.max(base, ...d) + pad];
  const x = (i: number) => (i / (d.length - 1)) * 600;
  const y = (v: number) => height - ((v - lo) / (hi - lo)) * height;
  const path = d.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const c = d[d.length - 1] >= base ? "var(--color-lime)" : "var(--color-bad)";
  return (
    <svg viewBox={`0 0 600 ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }} role="img" aria-label="Динамика банка">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c} stopOpacity=".32" />
          <stop offset="1" stopColor={c} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`M0 ${y(base)}H600`} stroke="rgba(255,255,255,.22)" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
      <path d={`${path}L600 ${height}L0 ${height}Z`} fill={`url(#${id})`} />
      <path d={path} fill="none" stroke={c} strokeWidth="2.2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Точность в скользящем окне и порог модели. */
export function Accuracy({ pts }: { pts: { acc: number; thr: number; label: string; won: boolean }[] }) {
  const [W, H, P] = [600, 170, 30];
  const x = (i: number) => (pts.length > 1 ? P + (i / (pts.length - 1)) * (W - P - 8) : W / 2);
  const y = (v: number) => 10 + ((100 - v) / 100) * (H - 26);
  const line = (k: "acc" | "thr") => pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label="Точность прогнозов и порог модели">
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <path d={`M${P} ${y(v)}H${W - 8}`} stroke="rgba(255,255,255,.07)" />
          <text x={P - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#77869b">{v}</text>
        </g>
      ))}
      <path d={line("thr")} fill="none" stroke="var(--color-gold)" strokeWidth="2" strokeDasharray="6 5" />
      <path d={line("acc")} fill="none" stroke="var(--color-lime)" strokeWidth="2.5" strokeLinejoin="round" />
      {pts.map((p, i) => (
        <circle key={i} cx={x(i)} cy={y(p.acc)} r="4" fill={p.won ? "var(--color-lime)" : "var(--color-bad)"} stroke="var(--color-panel)" strokeWidth="1.5">
          <title>{`${p.label}: ${p.won ? "зашёл" : "мимо"}, точность ${p.acc}%`}</title>
        </circle>
      ))}
    </svg>
  );
}
