"use client";

import { pct } from "@/lib/format";
import { selectTopPicks, type TopPick, type TopPickContext } from "@/lib/topPicks";
import { Logo } from "./ui";

const number1 = (value: number) => value.toFixed(1).replace(".", ",");

type IconKind = "corner" | "card" | "foul" | "btts" | "total" | "handicap" | "generic";

function pickIconKind(pick: TopPick): IconKind {
  const text = `${pick.id} ${pick.label}`.toLowerCase();
  if (text.includes("углов")) return "corner";
  if (text.includes("карточ")) return "card";
  if (text.includes("фол")) return "foul";
  if (text.includes("обе забьют") || text.includes("btts")) return "btts";
  if (text.includes("фора") || text.includes(":hcp:")) return "handicap";
  if (text.includes("тотал") || text.includes("тб") || text.includes("тм") || text.includes(":total:")) return "total";
  return "generic";
}

function MarketIcon({ pick, index }: { pick: TopPick; index: number }) {
  const kind = pickIconKind(pick);
  const style = { animationDelay: `${index * 0.4}s` } as const;
  const cls = "top-pick-icon h-[19px] w-[19px]";

  if (kind === "corner") {
    return (
      <svg viewBox="0 0 24 24" className={cls} style={style} aria-hidden>
        <path d="M6.5 3v18.5" stroke="#e5e7eb" strokeWidth="2" strokeLinecap="round" />
        <path
          d="M6.5 3.2c3.4-1 6.9 1 11.1.4L15.1 8l2.5 4.4c-4.2.6-7.7-1.4-11.1-.4V3.2z"
          fill="#facc15"
          stroke="#ca8a04"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <path d="M6.5 3.2c3.4-1 6.9 1 11.1.4" fill="none" stroke="#fef9c3" strokeWidth="1" opacity="0.75" />
        <path d="M3 21.5h8" stroke="#e5e7eb" strokeWidth="2" strokeLinecap="round" />
        <circle cx="6.5" cy="2.6" r="1.3" fill="#f8fafc" />
      </svg>
    );
  }
  if (kind === "card") {
    return (
      <svg viewBox="0 0 24 24" className={cls} style={style} aria-hidden>
        <rect x="5" y="3" width="10" height="17" rx="2" fill="#fbbf24" transform="rotate(-14 10 11)" />
        <rect x="12" y="5" width="9" height="15" rx="2" fill="#f97316" transform="rotate(14 16 12)" />
      </svg>
    );
  }
  if (kind === "foul") {
    return (
      <svg viewBox="0 0 24 24" className={cls} style={style} fill="none" aria-hidden>
        <path d="M4 5h14" stroke="#93c5fd" strokeWidth="2" strokeLinecap="round" />
        <circle cx="9" cy="14" r="5" fill="#172554" stroke="#93c5fd" strokeWidth="1.6" />
        <circle cx="9" cy="14" r="1.6" fill="#dbeafe" />
        <path d="M13 11h8l-1.5 4H13" stroke="#93c5fd" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "btts") {
    return (
      <span
        className="top-pick-icon inline-flex h-4 items-center justify-center rounded-full border border-sky/60 bg-[#172554] px-1 text-[8px] font-extrabold leading-none text-white"
        style={style}
        aria-hidden
      >
        ОЗ
      </span>
    );
  }
  if (kind === "handicap") {
    return (
      <span className="top-pick-icon text-[12px] font-extrabold leading-none text-sky" style={style} aria-hidden>
        ±
      </span>
    );
  }

  const bar = kind === "total" ? "#f5a524" : "#a3b0c2";
  const trend = kind === "total" ? "#fde68a" : "#cbd5e1";
  return (
    <svg viewBox="0 0 24 24" className={cls} style={style} fill="none" aria-hidden>
      <path d="M4 20V11m5 9V5m5 15v-8m5 8V8" stroke={bar} strokeWidth="2.2" strokeLinecap="round" />
      <path d="M3 8l5-3 5 3 6-4" stroke={trend} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18 3h3v3" stroke={trend} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TeamMark({
  name,
  abbr,
  logo,
  side,
}: {
  name?: string;
  abbr?: string;
  logo?: string | null;
  side: "home" | "away";
}) {
  if (logo) return <Logo src={logo} abbr={abbr ?? name ?? ""} size={26} framed={false} />;
  const letter = (abbr?.trim() || name?.trim() || "?").slice(0, 1).toUpperCase();
  return (
    <span
      aria-hidden
      className="inline-flex h-[26px] w-[24px] shrink-0 items-center justify-center text-[11px] font-extrabold text-white"
      style={{
        background:
          side === "home"
            ? "linear-gradient(135deg,#38bdf8,#2563eb 52%,#7c3aed)"
            : "linear-gradient(135deg,#fbbf24,#f97316 48%,#e11d48)",
        clipPath: "polygon(0 0,100% 0,88% 70%,50% 100%,12% 70%)",
      }}
    >
      {letter}
    </span>
  );
}

/**
 * Compact top-three block: one small dark rectangle with team marks on top and
 * exactly three dense rows. Display-only — it never changes the model, the
 * main prediction, or the internal express pool. Lines without a real
 * bookmaker price or without a numerical estimate are not shown.
 */
export function TopPicks(context: TopPickContext) {
  const picks = selectTopPicks(context);
  const hasSpecials = (context.specials?.lines?.length ?? 0) > 0;
  const title = "Рекомендуем";
  const showTeams = Boolean(context.homeName || context.awayName);
  const avg = context.specials?.avg;
  const cards = context.specials?.cards;
  const homeSub =
    avg && avg.n > 0 && avg.home != null
      ? `угловые ${number1(avg.home)}`
      : cards && cards.n > 0 && cards.home != null
        ? `карточки ${number1(cards.home)}`
        : null;
  const awaySub =
    avg && avg.n > 0 && avg.away != null
      ? `угловые ${number1(avg.away)}`
      : cards && cards.n > 0 && cards.away != null
        ? `карточки ${number1(cards.away)}`
        : null;

  return (
    <section
      className="mb-3 break-inside-avoid rounded-[14px] border border-line bg-[#050708] px-3 py-2.5 text-fg"
      aria-label="Три самые уверенные линии от аналитики"
    >
      {showTeams && (
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <TeamMark name={context.homeName} abbr={context.homeAbbr} logo={context.homeLogo} side="home" />
            <div className="min-w-0">
              <div className="truncate text-[10.5px] font-bold leading-tight">{context.homeName ?? "Хозяева"}</div>
              {homeSub && <div className="tnum truncate text-[7.5px] leading-tight text-mut2">{homeSub}</div>}
            </div>
          </div>
          <div className="shrink-0 text-center">
            {context.league && (
              <div className="max-w-[90px] truncate text-[6.5px] font-semibold uppercase tracking-[0.08em] text-mut2">
                {context.league}
              </div>
            )}
            <div className="text-[11px] font-bold leading-tight text-mut">VS</div>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-right">
            <div className="min-w-0">
              <div className="truncate text-[10.5px] font-bold leading-tight">{context.awayName ?? "Гости"}</div>
              {awaySub && <div className="tnum truncate text-[7.5px] leading-tight text-mut2">{awaySub}</div>}
            </div>
            <TeamMark name={context.awayName} abbr={context.awayAbbr} logo={context.awayLogo} side="away" />
          </div>
        </div>
      )}

      <div className={showTeams ? "mt-2 border-t border-white/[0.08] pt-2" : ""}>
        <div className="relative">
          <span aria-hidden className="invisible block text-center text-[13px] font-extrabold leading-tight">
            {title}
          </span>
          <h2 className="absolute inset-0 flex items-center justify-center text-center text-[13px] font-extrabold leading-tight text-gold">
            {title}
          </h2>
          <span className="absolute right-6 top-1/2 -translate-y-1/2 text-right text-[8px] leading-tight text-mut2">
            {hasSpecials ? "топ-3 · остальные скрыты" : `${picks.length} из 3 · остальные скрыты`}
          </span>
        </div>
      </div>

      {picks.length ? (
        <div className="divide-y divide-white/[0.07]" aria-label="Три выбранные аналитикой линии">
          {picks.map((pick, index) => {
            const decided = pick.status === "won" || pick.status === "lost" || pick.status === "void";
            return (
              <article
                key={pick.id}
                data-top-pick={pick.id}
                className="py-[7px]"
                aria-label={`${index + 1}. ${pick.label}, коэффициент ${pick.odds.toFixed(2)}, уверенность ${pct(pick.probability)}. ${pick.reason}`}
              >
                {/* Название слева и коэффициент справа сдвинуты от краёв карточки к центру. */}
                <div className="flex items-center gap-2 px-6">
                  <span
                    className="flex h-[23px] w-[23px] shrink-0 items-center justify-center rounded-[7px] border border-white/[0.08] bg-[#0b0f14]"
                    aria-hidden
                  >
                    <MarketIcon pick={pick} index={index} />
                  </span>
                  <h3 className="min-w-0 flex-1 truncate text-[11px] font-bold leading-tight text-fg" title={pick.label}>
                    {pick.label}
                  </h3>
                  <span
                    className="tnum shrink-0 text-[17px] font-extrabold leading-none text-gold"
                  >
                    {pick.odds.toFixed(2)}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline gap-1.5 px-6 text-[9px] leading-tight">
                  <span className="tnum shrink-0 text-[11.5px] font-extrabold text-gold">{pct(pick.probability)}</span>
                  {decided && (
                    <span
                      className={`shrink-0 text-[8px] font-extrabold ${pick.status === "won" ? "text-ok" : pick.status === "lost" ? "text-bad" : "text-mut2"}`}
                      aria-hidden
                    >
                      {pick.status === "won" ? "✓" : pick.status === "lost" ? "✗" : "↺"}
                    </span>
                  )}
                  <span className="ml-auto max-w-[64px] shrink-0 truncate text-[7.5px] text-mut2" title={pick.book}>
                    {pick.book}
                  </span>
                </div>
                {/* Full-wide centred reason: wraps to two lines instead of being squeezed into one truncated line. */}
                <p
                  className="mt-0.5 overflow-hidden text-center text-[9px] leading-snug text-[#cbd5e1] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]"
                  title={pick.reason}
                >
                  <b className="font-bold text-fg">Почему:</b> {pick.reason}
                </p>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="py-2 text-[10px] leading-snug text-mut">
          Пока нет трёх линий с реальной ценой и оценкой. Блок заполнится, когда аналитика сможет оценить доступные исходы.
        </p>
      )}

      <p className="sr-only">
        Показаны не более трёх вариантов. Проценты — оценка модели, а не гарантия; решение о ставке остаётся за пользователем.
      </p>
    </section>
  );
}
