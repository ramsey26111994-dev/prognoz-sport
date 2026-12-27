"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Ev, Snapshot } from "@/lib/types";
import { dayOf } from "@/lib/eventTiming";

export { dayOf } from "@/lib/eventTiming";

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

// v6: старые записи могли содержать пустые эмблемы и дубли форм.
const SNAP = "prognoz:snapshot:v6";
const SNAP_ETAG = "prognoz:snapshot:etag:v6";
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

export function DataProvider({ initial, children }: { initial: Snapshot; children: ReactNode }) {
  const [snap, setSnap] = useState(initial);
  const [saved, setSaved] = useState<Ev[]>([]);
  const [busy, setBusy] = useState(false);
  const last = useRef(initial.now);
  const snapshotTime = useRef(initial.now);
  const buildRef = useRef(initial.buildId);

  const load = useCallback(async (fresh = false) => {
    if (document.visibilityState !== "visible") return;
    const headers: Record<string, string> = {};
    if (!fresh) {
      const etag = (() => {
        try {
          return localStorage.getItem(SNAP_ETAG);
        } catch {
          return null;
        }
      })();
      if (etag) headers["If-None-Match"] = etag;
    }
    // Принудительное обновление не должно получить 304 по старому ETag или
    // ответ из браузерного кэша: статистика и экспрессы должны пересчитаться.
    const r = await fetch(`/api/snapshot${fresh ? "?fresh=1" : ""}`, { headers, cache: "no-store" }).catch(() => null);
    if (!r) return;
    if (r.status === 304) return; // ответ не изменился — состояние не трогаем
    if (!r.ok) return;
    const s = (await r.json()) as Snapshot;
    // Параллельный обычный polling может прийти позже fresh-ответа с более
    // старым снимком. Не откатываем статистику и экспрессы к нему.
    if (s.now < snapshotTime.current) return;
    snapshotTime.current = s.now;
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
  }, [initial.now, initial.quota.expandedWindow, load]);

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
