"use client";

import { useId, useState, type ReactNode } from "react";
import type { Cat, CheckStatus, PickStatus, SourceCheck, SourceTag, TeamColors } from "@/lib/types";
import { proxiedImageUrl } from "@/lib/image";
import { IconBasketball, IconChevron, IconFootball, IconGamepad, IconHockey, IconTennis, IconVolleyball } from "./icons";

/** Прямая картинка имеет приоритет; известный CDN повторяется через same-origin proxy. */
function useRemoteImage(src: string | null | undefined) {
  const [directFailed, setDirectFailed] = useState<string | null>(null);
  const [proxyFailed, setProxyFailed] = useState<string | null>(null);
  // Legacy localStorage не прошёл проверку типа: не даём object/number попасть
  // в DOM как src и не вызываем startsWith у не-string значения.
  const safeSrc = typeof src === "string" && src.trim() ? src : null;
  const proxy = proxiedImageUrl(safeSrc);
  const useProxy = Boolean(safeSrc && proxy !== safeSrc && directFailed === safeSrc);
  const failed = safeSrc != null && (useProxy ? proxyFailed === safeSrc : directFailed === safeSrc);
  const imageSrc = useProxy ? proxy : safeSrc;
  const onError = () => {
    if (!safeSrc) return;
    if (useProxy) setProxyFailed(safeSrc);
    else setDirectFailed(safeSrc);
  };
  return { src: imageSrc, failed, onError };
}

export const Card = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <section className={`rounded-[14px] border border-line bg-panel ${className}`}>{children}</section>
);

export function Block({
  title,
  sub,
  hint,
  source,
  toggleable = false,
  defaultOpen = true,
  children,
}: {
  title: string;
  sub?: string;
  hint?: ReactNode;
  source?: SourceTag | null;
  /** Chevron in the header expands/collapses the body when set. */
  toggleable?: boolean;
  /** Initial state for a toggleable block; false starts collapsed. */
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const expanded = !toggleable || open;
  return (
    <Card className="mb-3 break-inside-avoid p-3">
      <div className={`${expanded ? "mb-2.5 " : ""}flex flex-wrap items-center gap-2`}>
        {toggleable ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? `Свернуть блок: ${title}` : `Показать блок: ${title}`}
            className="flex min-w-[165px] flex-1 items-center gap-2 text-left"
          >
            <span className="min-w-0">
              {sub && <span className="block text-[10px] font-bold uppercase tracking-[0.08em] text-mut2">{sub}</span>}
              <span className="block text-[14px] font-bold leading-snug">{title}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-panel2 px-2 py-1 text-[10px] font-bold leading-none text-mut transition-colors hover:text-fg">
              {open ? "Свернуть" : "Нажми"}
              <IconChevron size={11} className={`transition-transform ${open ? "rotate-90" : ""}`} />
            </span>
          </button>
        ) : (
          <div className="min-w-0 flex-1">
            {sub && <div className="text-[10px] font-bold uppercase tracking-[0.08em] text-mut2">{sub}</div>}
            <h2 className="text-[14px] font-bold leading-snug">{title}</h2>
          </div>
        )}
        {hint && <span className="text-right text-[11px] text-mut2">{hint}</span>}
        {source && <Source tag={source} />}
      </div>
      {expanded && children}
    </Card>
  );
}

export function Source({ tag, className = "" }: { tag: SourceTag; className?: string }) {
  const c = tag.status === "ok" ? "bg-ok" : tag.status === "fallback" ? "bg-gold" : "bg-mut2";
  const stLabel = tag.status === "ok" ? "OK" : tag.status === "fallback" ? "резерв" : "пусто";
  return (
    <span
      title={tag.note}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-panel2 px-2 py-0.5 text-[10.5px] font-medium text-mut ${className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${c}`} />
      <span className="max-w-[155px] truncate">{tag.name}</span>
      <b className={`rounded px-1 py-[1px] text-[9.5px] ${tag.status === "ok" ? "bg-ok/15 text-ok" : tag.status === "fallback" ? "bg-gold/15 text-gold" : "bg-raise text-mut2"}`}>
        {stLabel}
      </b>
    </span>
  );
}

const CHECK: Record<CheckStatus, [string, string]> = {
  ok: ["OK", "text-ok"],
  empty: ["пусто", "text-mut"],
  "403": ["403", "text-bad"],
  "404": ["404", "text-bad"],
  rate: ["лимит запросов", "text-gold"],
  error: ["нет ответа", "text-bad"],
};

/** Какие источники действительно опрошены и чем это закончилось. */
export function Checks({ list, className = "mt-2.5" }: { list?: SourceCheck[]; className?: string }) {
  if (!list?.length) return null;
  const one = list.length === 1 && list[0].status === "ok";
  return (
    <p className={`text-[11px] leading-relaxed text-mut2 ${className}`}>
      {one ? "Источник: " : "Проверено: "}
      {list.map((c, i) => (
        <span key={c.name}>
          {i > 0 && ", "}
          <span className="text-mut">{c.name}</span> (<b className={CHECK[c.status][1]}>{CHECK[c.status][0]}</b>
          {c.note ? `, ${c.note}` : ""})
        </span>
      ))}
    </p>
  );
}

/** Пояснение вместо пустоты: что именно не опубликовано и где искали. */
export function NoDataBox({ title, note, checks }: { title: string; note?: string; checks?: SourceCheck[] }) {
  return (
    <div className="rounded-xl border border-line bg-panel2 px-3 py-2.5">
      <div className="text-[12px] font-semibold text-fg/90">{title}</div>
      {note && <p className="mt-1 text-[11.5px] leading-relaxed text-mut">{note}</p>}
      <Checks list={checks} className="mt-1.5" />
    </div>
  );
}

/** Логотип команды: тёмная подложка rgba(255,255,255,0.04) без белых ушей, либо монограмма. */
export function Logo({
  src,
  abbr,
  size = 28,
  framed = true,
  tint,
}: {
  src?: string | null;
  abbr: string;
  size?: number;
  framed?: boolean;
  tint?: string;
}) {
  const image = useRemoteImage(src);
  const label = typeof abbr === "string" ? abbr : "";
  const ok = Boolean(image.src) && !image.failed;
  const pad = size >= 56 ? 7 : size >= 28 ? 3 : 2;
  const radius = size >= 56 ? "rounded-2xl" : "rounded-lg";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${
        framed ? `${radius} border border-white/[0.08] bg-white/[0.04]` : ""
      }`}
      style={{
        width: size,
        height: size,
        padding: ok && framed ? pad : 0,
        backgroundColor: !ok && tint ? `${tint}22` : undefined,
      }}
    >
      {ok ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image.src!}
          alt={label}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={image.onError}
          className="h-full w-full object-contain drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]"
        />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center font-extrabold tracking-tight text-fg/90"
          style={{ fontSize: Math.max(9, Math.round(size * 0.34)) }}
        >
          {label.slice(0, 3).toUpperCase()}
        </span>
      )}
    </span>
  );
}

/** SVG-джерси / свитер / майка клуба в цветах команды без белых прямоугольников. */
export function JerseyBadge({
  cat,
  colors,
  number,
  logo,
  abbr,
  size = 40,
}: {
  cat: Cat;
  colors: TeamColors;
  number?: string | null;
  logo?: string | null;
  abbr: string;
  size?: number;
}) {
  const gid = useId();
  const isBasketball = cat === "basketball";
  const isHockey = cat === "hockey";
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: Math.round(size * 0.94) }}>
      <svg viewBox="0 0 44 40" className="h-full w-full drop-shadow-[0_3px_5px_rgba(0,0,0,0.5)]" aria-hidden>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={colors.primary} />
            <stop offset="1" stopColor={colors.primary} stopOpacity="0.8" />
          </linearGradient>
        </defs>
        {isBasketball ? (
          // Баскетбольная майка без рукавов
          <path
            d="M14 3h4q4 6 8 0h4l3 10v24q0 1-1 1H12q-1 0-1-1V13l3-10Z"
            fill={`url(#${gid})`}
            stroke={colors.secondary}
            strokeOpacity="0.7"
            strokeWidth="1.3"
          />
        ) : (
          // Хоккейный свитер / футбольная / волейбольная джерси
          <>
            <path
              d="M14 2 3 8l4 10 5-2v21q0 1 1 1h18q1 0 1-1V16l5 2 4-10L30 2q-8 7-16 0Z"
              fill={`url(#${gid})`}
              stroke="rgba(255,255,255,0.5)"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            {isHockey && <path d="M12 31h20" stroke={colors.secondary} strokeOpacity="0.75" strokeWidth="2.2" />}
          </>
        )}
      </svg>
      {logo ? (
        <span className="absolute left-1/2 top-[55%] flex h-[44%] w-[44%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-ink/80 p-[2px] ring-1 ring-white/25">
          <Logo src={logo} abbr={abbr} size={Math.max(13, Math.round(size * 0.36))} framed={false} />
        </span>
      ) : (
        <b className="tnum absolute left-1/2 top-[56%] -translate-x-1/2 -translate-y-1/2 text-[10px] font-extrabold text-white drop-shadow">
          {number || abbr.slice(0, 2)}
        </b>
      )}
    </span>
  );
}

/** Компактная пилюля исхода матча 18–20px: В (зелёная), Н (серая/жёлтая), П (красная). */
export function FormPill({ r }: { r: "W" | "D" | "L" }) {
  const map = {
    W: ["В", "bg-ok/20 text-ok border-ok/30"],
    D: ["Н", "bg-gold/15 text-gold border-gold/25"],
    L: ["П", "bg-bad/20 text-bad border-bad/30"],
  } as const;
  const [label, cls] = map[r];
  return (
    <span className={`inline-flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-md border text-[10px] font-extrabold ${cls}`}>
      {label}
    </span>
  );
}

export function Flag({ src, title }: { src: string | null; title?: string | null }) {
  const image = useRemoteImage(src);
  if (!image.src || image.failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={image.src}
      alt={title ?? ""}
      title={title ?? undefined}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={image.onError}
      className="h-3.5 w-[18px] shrink-0 rounded-[2px] object-contain"
    />
  );
}

export function Photo({ src, name, number, size = 34 }: { src: string | null; name: string; number?: string | null; size?: number }) {
  // Запоминаем неудачный URL, а не «bad forever»: после дозагрузки фото
  // того же игрока новый src должен снова попытаться отобразиться.
  const image = useRemoteImage(src);
  const bad = image.failed;
  const safeName = typeof name === "string" ? name : "";
  const parts = safeName.trim().split(/\s+/);
  const mono = parts.length > 1 ? (parts[0][0] + parts[1][0]).toUpperCase() : safeName.slice(0, 2).toUpperCase();
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-raise text-[10.5px] font-bold text-mut"
      style={{ width: size, height: size }}
    >
      {image.src && !bad ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image.src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={image.onError} className="h-full w-full object-cover object-top" />
      ) : (
        number ? `№${number}` : mono
      )}
    </span>
  );
}

export const LiveDot = () => (
  <span aria-label="LIVE" role="img" data-live-indicator className="blink h-1.5 w-1.5 shrink-0 rounded-full bg-bad" />
);

const ST: Record<PickStatus, [string, string]> = {
  won: ["✓ зашёл", "bg-ok/15 text-ok border border-ok/25"],
  lost: ["✗ мимо", "bg-bad/15 text-bad border border-bad/25"],
  void: ["возврат", "bg-raise text-mut border border-line"],
  pending: ["ожидается", "bg-raise text-mut border border-line"],
};

export function Status({ s, live }: { s: PickStatus; live?: boolean }) {
  const [t, c] = ST[s];
  return (
    <span className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold ${c}`}>
      {s === "pending" && live ? "зафиксирован" : t}
    </span>
  );
}

const CI: Record<Cat, typeof IconFootball> = {
  football: IconFootball,
  hockey: IconHockey,
  basketball: IconBasketball,
  tennis: IconTennis,
  volleyball: IconVolleyball,
  esports: IconGamepad,
};

export function CatIcon({ cat, size = 16 }: { cat: Cat; size?: number }) {
  const I = CI[cat];
  return <I size={size} />;
}
