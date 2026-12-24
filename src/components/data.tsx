"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Day, Ev, Snapshot } from "@/lib/types";

interface Ctx {
  snap: Snapshot;
  busy: boolean;
  refresh: () => Promise<void>;
  saved: Ev[];
  isSaved: (key: string) => boolean;
  toggle: (ev: Ev) => void;
}
const C = createContext<Ctx | null>(null);
export const useData = () => useContext(C)!;

const SNAP = "prognoz:snapshot:v5";
const SNAP_ETAG = "prognoz:snapshot:etag";
const SAVED = "prognoz:saved";
const read = <T,>(k: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "null") as T | null;
  } catch {
    return null;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // хранилище переполнено или запрещено — работаем в памяти
  }
};

const mskDay = (t: number) => Math.floor((t + 10_800_000) / 86_400_000);
// Клиентская копия dayOf: после правок в engine.ts обязательно дублировать сюда.
// Проверка деплоя после сброса build-rate-limit.
// Повторный деплой: правило Суперлиги России (rulesRev 7).
// Повторный деплой: чип «Задержка матча» в фильтрах.
// Повторный деплой: футбол только от 1.2 (rulesRev 9).
// Повторный деплой: архив просроченных > 4 часов.
// Повторный деплой: view() pre + счёт → in.
// Повторный деплой: авто-перезагрузка при смене сборки.
// Повторный деплой: кэш не возвращает архивные.
export function dayOf(e: Ev, now: number, expandTomorrow = false): Day | null {
  // Дублирует серверный dayOf в engine.ts: держать обе копии в синхроне,
  // иначе просроченные матчи останутся на «Сегодня», а «Задержка» будет пустой.
  if (e.state === "in" || (e.state === "pre" && e.hs != null && e.as != null && now > e.ts + 5 * 60_000)) return "live";
  const d = mskDay(e.ts) - mskDay(now);
  if (e.state === "post") return d >= -1 ? "past" : null;
  if (e.state !== "pre") return null;
  // Просрочено больше 4 часов и счёта нет: матч уже сыгран/перенесён, а фид
  // молчит — убираем из ленты (архив), чтобы не мешал действующим событиям.
  if (e.hs == null && e.as == null && now - e.ts > 4 * 3_600_000) return null;
  // Старт давно пропущен, а фид всё ещё говорит «до матча»: это задержка,
  // а не расписание — показываем отдельно, пока не узнаем исход
  if (now - e.ts > 45 * 60_000) return "delayed";
  if (d === 0 || (d < 0 && now - e.ts < 3_600_000)) return "today";
  if (d === 1 || (expandTomorrow && d === 2)) return "tomorrow";
  return null;
}

export function DataProvider({ initial, children }: { initial: Snapshot; children: ReactNode }) {
  const [snap, setSnap] = useState(initial);
  const [saved, setSaved] = useState<Ev[]>([]);
  const [busy, setBusy] = useState(false);
  const last = useRef(initial.now);
  const buildRef = useRef(initial.buildId);

  const load = useCallback(async (fresh = false) => {
    if (document.visibilityState !== "visible") return;
    const headers: Record<string, string> = {};
    const etag = (() => {
      try {
        return localStorage.getItem(SNAP_ETAG);
      } catch {
        return null;
      }
    })();
    if (!fresh && etag) headers["If-None-Match"] = etag;
    const r = await fetch(`/api/snapshot${fresh ? "?fresh=1" : ""}`, { headers }).catch(() => null);
    if (!r) return;
    if (r.status === 304) return; // ответ не изменился — состояние не трогаем
    if (!r.ok) return;
    const s = (await r.json()) as Snapshot;
    // Сервер уже на новой сборке, а бандл в этой вкладке — старый: перезагружаемся,
    // иначе фиксы (архив, счёт, чипы) не появятся, пока вкладку не закроют вручную.
    if (s.buildId && buildRef.current && s.buildId !== buildRef.current) {
      let lastReload = 0;
      try {
        const v = sessionStorage.getItem("prognoz-build-reload");
        lastReload = v ? +v : 0;
      } catch {
        /* хранилище недоступно — полагаемся на сам факт перезагрузки */
      }
      if (Date.now() - lastReload > 10 * 60_000) {
        try {
          sessionStorage.setItem("prognoz-build-reload", String(Date.now()));
        } catch {
          /* ignore */
        }
        window.location.reload();
        return;
      }
    }
    buildRef.current = s.buildId;
    const nextEtag = r.headers.get("etag");
    if (nextEtag) {
      try {
        localStorage.setItem(SNAP_ETAG, nextEtag);
      } catch {
        // хранилище переполнено — опрос продолжит без ETag
      }
    }
    last.current = Date.now();
    setSnap(s);
    write(SNAP, s);
  }, []);

  useEffect(() => {
    const c = read<Snapshot>(SNAP);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved(read<Ev[]>(SAVED) ?? []);
    if (c?.events && initial.now - c.now < 6 * 3_600_000)
      setSnap((s) => {
        if (!s.partial) return s;
        const have = new Set(s.events.map((e) => e.key));
        // Архивные по актуальному dayOf (просрочка > 4 ч без счёта) из старого
        // кэша не возвращаем — иначе убраные события снова всплывают в ленте.
        return {
          ...s,
          events: [...s.events, ...c.events.filter((e) => !have.has(e.key) && dayOf(e, initial.now, initial.quota.expandedWindow) !== null)],
        };
      });
    void load();
    // Live-обновление и расчёт банка каждые 90 секунд
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 90_000);
    const wake = () => document.visibilityState === "visible" && Date.now() - last.current > 90_000 && void load();
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [initial.now, load]);

  const refresh = useCallback(async () => {
    setBusy(true);
    await load(true);
    setBusy(false);
  }, [load]);

  const keys = useMemo(() => new Set(saved.map((e) => e.key)), [saved]);
  const live = useMemo(() => {
    const m = new Map(snap.events.map((e) => [e.key, e]));
    return saved.map((e) => m.get(e.key) ?? e);
  }, [snap, saved]);
  const toggle = useCallback((ev: Ev) => {
    setSaved((p) => {
      const n = p.some((e) => e.key === ev.key) ? p.filter((e) => e.key !== ev.key) : [ev, ...p];
      write(SAVED, n);
      return n;
    });
  }, []);
  const isSaved = useCallback((k: string) => keys.has(k), [keys]);

  return <C.Provider value={{ snap, busy, refresh, saved: live, isSaved, toggle }}>{children}</C.Provider>;
}
