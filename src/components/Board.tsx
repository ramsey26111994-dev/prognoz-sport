"use client";

import { useState } from "react";
import type { Cat, Detail, Ev, Lineup, Player, TeamColors } from "@/lib/types";
import { Checks, Flag, JerseyBadge, Logo, NoDataBox, Source } from "./ui";

const L = "rgba(255,255,255,.26)";

function Surface({ cat }: { cat: Cat }) {
  if (cat === "hockey")
    return (
      <svg viewBox="0 0 300 340" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <rect width="300" height="340" fill="#152636" />
        <rect x="9" y="9" width="282" height="322" rx="44" fill="#192e42" stroke={L} strokeWidth="1.5" />
        <path d="M9 112H291M9 228H291" stroke="#3b82f6" strokeOpacity=".65" strokeWidth="2.4" />
        <path d="M9 170H291" stroke="#ef4444" strokeOpacity=".65" strokeWidth="2.4" />
        <circle cx="150" cy="170" r="32" fill="none" stroke={L} strokeWidth="1.4" />
        {[[72, 62], [228, 62], [72, 278], [228, 278]].map(([x, y]) => (
          <circle key={`${x}${y}`} cx={x} cy={y} r="22" fill="none" stroke={L} strokeWidth="1.2" />
        ))}
        <path d="M124 331a26 22 0 0 1 52 0Z" fill="#ef4444" fillOpacity=".18" stroke="#ef4444" strokeOpacity=".6" />
      </svg>
    );
  if (cat === "basketball")
    return (
      <svg viewBox="0 0 300 340" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <rect width="300" height="340" fill="#543620" />
        {Array.from({ length: 10 }, (_, i) => (
          <rect key={i} x={i * 30} width="15" height="340" fill="#fff" fillOpacity=".025" />
        ))}
        <g fill="none" stroke="rgba(255,255,255,.38)" strokeWidth="1.5">
          <rect x="10" y="10" width="280" height="320" />
          <rect x="105" y="10" width="90" height="116" fill="#000" fillOpacity=".12" />
          <circle cx="150" cy="126" r="38" />
          <path d="M34 10V58C40 210 260 210 266 58V10M105 330a45 40 0 0 1 90 0" />
          <circle cx="150" cy="34" r="8" stroke="#fb923c" />
          <path d="M130 24h40" />
        </g>
      </svg>
    );
  if (cat === "esports") return <div className="absolute inset-0 bg-gradient-to-b from-raise to-panel2" aria-hidden />;
  if (cat === "volleyball")
    return (
      <svg viewBox="0 0 300 320" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <rect width="300" height="320" fill="#1b3550" />
        <rect x="18" y="16" width="264" height="288" rx="4" fill="#c26a3d" fillOpacity=".82" stroke="rgba(255,255,255,.55)" strokeWidth="1.8" />
        <path d="M12 160H288" stroke="#ffffff" strokeWidth="3" strokeDasharray="6 3" />
        <path d="M18 112H282M18 208H282" stroke="rgba(255,255,255,.55)" strokeWidth="1.4" />
      </svg>
    );
  return (
    <svg viewBox="0 0 300 400" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
      {Array.from({ length: 10 }, (_, i) => (
        <rect key={i} y={i * 40} width="300" height="40" fill={i % 2 ? "#163527" : "#1b3f2f"} />
      ))}
      <g fill="none" stroke={L} strokeWidth="1.5">
        <rect x="10" y="10" width="280" height="380" rx="6" />
        <path d="M10 200H290M76 10v52h148V10M110 10v20h80V10M76 390v-52h148v52M110 390v-20h80v20" />
        <circle cx="150" cy="200" r="40" />
      </g>
    </svg>
  );
}

function Spot({
  cat,
  p,
  x,
  y,
  colors,
  logo,
  abbr,
  w,
}: {
  cat: Cat;
  p: Player;
  x: number;
  y: number;
  colors: TeamColors;
  logo: string | null;
  abbr: string;
  w: number;
}) {
  return (
    <div className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center" style={{ left: `${x}%`, top: `${y}%`, width: `${w}%` }}>
      <JerseyBadge cat={cat} colors={colors} number={p.number} logo={logo} abbr={abbr} size={40} />
      <span className="mt-0.5 flex max-w-full items-center gap-1 rounded-md border border-white/12 bg-ink/90 px-1.5 py-0.5 text-[10.5px] font-semibold leading-tight shadow">
        <Flag src={p.flag} title={p.nat} />
        <span className="truncate">{p.name}</span>
      </span>
      {(p.freq || p.value) && (
        <span className="mt-0.5 flex items-center justify-center gap-1">
          {p.freq && <span className="tnum rounded bg-ink/70 px-1 text-[9.5px] leading-tight text-fg/75">{p.freq}</span>}
          {p.value && (
            <span
              className="tnum rounded border border-gold bg-gold px-1 text-[9.5px] font-extrabold leading-tight text-black"
              title="Рыночная стоимость игрока — Transfermarkt, евро"
            >
              {p.value}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export interface TeamSideMeta {
  name: string;
  logo: string | null;
  abbr: string;
  colors: TeamColors;
}

/** Единая тактическая доска с переключателем команд и звеньев/групп (как на референсе). */
export function TacticalBoard({
  cat,
  home,
  away,
  lineups,
  tennis,
  pre,
  ready,
  ranks,
}: {
  cat: Cat;
  home: TeamSideMeta;
  away: TeamSideMeta;
  lineups: Detail["lineups"];
  tennis: Detail["tennis"];
  /** Матч ещё не начался: официального состава может не быть */
  pre: boolean;
  ready: boolean;
  ranks?: Ev["ranks"];
}) {
  const [side, setSide] = useState<"home" | "away">("home");
  const [unit, setUnit] = useState(0);

  // Для тенниса вместо командной доски отображается карточка корта, покрытия и подачи/приёма
  if (cat === "tennis") {
    const rk = (r?: (number | null)[], one?: number | null) => (r?.some((x) => x) ? `№${r.map((x) => x ?? "б/р").join("/")}` : one ? `№${one}` : "без рейтинга");
    const surf = tennis?.surface ?? "Хард";
    const courtFill = surf === "Грунт" ? "#9a4a2a" : surf === "Трава" ? "#1e5638" : "#1f4c7a";
    return (
      <div className="space-y-3">
        <div className="relative flex h-[150px] items-center justify-between overflow-hidden rounded-xl border border-line px-4" style={{ background: courtFill }}>
          <svg viewBox="0 0 320 140" preserveAspectRatio="none" className="absolute inset-0 h-full w-full opacity-45" aria-hidden>
            <rect x="14" y="14" width="292" height="112" fill="none" stroke="#fff" strokeWidth="1.8" />
            <path d="M14 30H306M14 110H306M82 30v80M238 30v80M82 70H238" stroke="#fff" strokeWidth="1.3" />
            <path d="M160 10V130" stroke="#fff" strokeWidth="2.5" strokeDasharray="4 3" />
          </svg>
          <div className="relative z-10 flex flex-col items-center gap-1 rounded-xl bg-ink/80 px-3 py-2 text-center backdrop-blur-sm">
            <Logo src={home.logo} abbr={home.abbr} size={32} />
            <span className="max-w-[110px] truncate text-[12px] font-bold">{home.name}</span>
            <span className="tnum text-[10.5px] text-lime">{rk(ranks?.h, tennis?.home.rank)}</span>
          </div>
          <div className="relative z-10 rounded-full border border-white/20 bg-ink/85 px-3 py-1 text-center">
            <div className="text-[10px] uppercase tracking-wider text-mut">Покрытие</div>
            <div className="text-[13px] font-extrabold text-fg">{surf}</div>
          </div>
          <div className="relative z-10 flex flex-col items-center gap-1 rounded-xl bg-ink/80 px-3 py-2 text-center backdrop-blur-sm">
            <Logo src={away.logo} abbr={away.abbr} size={32} />
            <span className="max-w-[110px] truncate text-[12px] font-bold">{away.name}</span>
            <span className="tnum text-[10.5px] text-sky">{rk(ranks?.a, tennis?.away.rank)}</span>
          </div>
        </div>
        {tennis && (
          <div className="grid grid-cols-2 gap-2 text-[11.5px]">
            {[
              { s: home, p: tennis.home },
              { s: away, p: tennis.away },
            ].map(({ s, p }) => (
              <div key={s.name} className="rounded-xl bg-panel2 p-2.5">
                <div className="truncate font-semibold">{s.name}</div>
                <div className="tnum mt-1 text-mut">Сезон: <b className="text-fg">{p.seasonWL}</b></div>
                <div className="tnum text-mut">На покрытии: <b className="text-fg">{p.surfaceWL}</b></div>
                {p.serveNote && <div className="tnum mt-0.5 text-[11px] text-mut2">{p.serveNote}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const activeSide = side === "home" ? (lineups.home ? "home" : "away") : lineups.away ? "away" : "home";
  const lineup: Lineup | null = activeSide === "home" ? lineups.home : lineups.away;
  const meta = activeSide === "home" ? home : away;

  if (!lineup) {
    if (!ready) return <p className="rounded-xl bg-panel2 px-3 py-4 text-center text-[12px] text-mut">Собираем данные из источников…</p>;
    return (
      <NoDataBox
        title={pre ? "Официальный состав публикуется за 60–90 минут до матча" : "Состав этого матча не опубликован"}
        note="По последним матчам этих команд источники не отдают стартовые составы с фамилиями, поэтому и прогнозируемый состав собрать не из чего."
        checks={lineups.checks}
      />
    );
  }

  const safeUnit = Math.min(unit, lineup.units.length - 1);
  const rows = (lineup.units[safeUnit] ?? lineup.units[0]).rows;
  const n = rows.length;
  const goalieColors: TeamColors = { primary: "#475569", secondary: "#cbd5e1" };
  const hasValues =
    cat === "football" && (lineup.units.some((u) => u.rows.flat().some((pl) => pl.value)) || lineup.bench.some((pl) => pl.value));

  return (
    <div>
      {/* Шапка доски: источник + схема + переключатель команд как на референсе */}
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        {cat !== "esports" && (
          <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${lineup.confirmed ? "border-ok/35 bg-ok/12 text-ok" : "border-gold/35 bg-gold/12 text-gold"}`}>
            {lineup.confirmed ? "Официальный состав" : "Прогнозируемый состав"}
          </span>
        )}
        <Source tag={lineup.source} />
        {lineup.formation && (
          <span className="tnum rounded-full border border-line bg-panel2 px-2.5 py-0.5 text-[11px] font-semibold text-fg/90">
            {lineup.formation}
          </span>
        )}
      </div>

      {!lineup.confirmed && cat !== "esports" && (
        <p className="mb-2 text-[11.5px] leading-snug text-mut">
          {pre ? "Официальный состав публикуется за 60–90 минут до матча. " : "Официальный состав источники не отдали. "}
          <span className="text-gold">Прогноз модели</span>
          {lineup.predicted ? " по частоте выхода в старте и доступности игроков." : ", не официальный протокол."}
        </p>
      )}

      <div role="group" aria-label="Выбор команды" className="mb-2 flex gap-2">
        {(
          [
            ["home", home, Boolean(lineups.home)],
            ["away", away, Boolean(lineups.away)],
          ] as const
        ).map(([k, t, ok]) => (
          <button
            key={k}
            type="button"
            disabled={!ok}
            onClick={() => {
              setSide(k);
              setUnit(0);
            }}
            aria-pressed={activeSide === k}
            className={`flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border px-2.5 text-left text-[12.5px] font-bold ${
              activeSide === k
                ? "border-line2 bg-raise text-fg"
                : ok
                  ? "border-line bg-panel2 text-mut hover:text-fg"
                  : "border-line bg-panel2/50 text-mut2 opacity-50"
            }`}
          >
            <Logo src={t.logo} abbr={t.abbr} size={22} />
            <span className="truncate">{t.name}</span>
          </button>
        ))}
      </div>

      {lineup.units.length > 1 && (
        <div role="group" aria-label="Звенья и группы" className="mb-2.5 grid grid-cols-4 gap-1.5">
          {lineup.units.map((u, i) => (
            <button
              key={u.name}
              type="button"
              onClick={() => setUnit(i)}
              aria-pressed={i === safeUnit}
              className={`h-8 rounded-lg border text-[11.5px] font-semibold ${
                i === safeUnit ? "border-line2 bg-raise text-fg" : "border-line bg-panel2 text-mut hover:text-fg"
              }`}
            >
              {u.name.replace("Line ", "Группа ").replace("Звено ", "Группа ")}
            </button>
          ))}
        </div>
      )}

      <div className={`relative overflow-hidden rounded-2xl border border-line ${cat === "football" ? "h-[420px]" : cat === "esports" ? "h-[220px]" : "h-[330px]"}`}>
        <Surface cat={cat} />
        {rows.map((r, i) =>
          r.map((p, j) => (
            <Spot
              key={p.id}
              cat={cat}
              p={p}
              x={((j + 0.5) / r.length) * 94 + 3}
              y={n === 1 ? 50 : (cat === "football" ? 90 : 87) - (i / (n - 1)) * (cat === "football" ? 78 : 72)}
              w={Math.min(35, 96 / r.length)}
              colors={i === 0 && cat !== "esports" && cat !== "basketball" && cat !== "volleyball" ? goalieColors : meta.colors}
              logo={meta.logo}
              abbr={meta.abbr}
            />
          )),
        )}
      </div>

      {lineup.source.note && <p className="mt-1.5 text-[11px] text-mut2">{lineup.source.note}</p>}

      {lineup.units.length === 1 && lineup.bench.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {lineup.bench.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-md bg-panel2 px-1.5 py-0.5 text-[11px] text-mut">
              <Flag src={p.flag} title={p.nat} />
              {p.name}
              {p.value && (
                <span className="tnum rounded bg-gold px-1 font-extrabold text-black" title="Рыночная стоимость игрока — Transfermarkt, евро">
                  {p.value}
                </span>
              )}
            </span>
          ))}
        </div>
      )}
      <Checks list={lineups.checks} />
      {hasValues && (
        <p className="mt-1 text-[10px] leading-snug text-mut2">
          Цены игроков — Transfermarkt (открытый CC0-датасет), оценка в евро на дату снимка, не трансферная цена.
        </p>
      )}
    </div>
  );
}
