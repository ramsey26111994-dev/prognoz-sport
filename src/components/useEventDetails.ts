"use client";

import { useEffect, useRef, useState } from "react";
import type { Detail, Ev } from "@/lib/types";

export type EventDetails = { ev: Ev; detail: Detail; ready: boolean };

const POLL_MS: Record<string, number> = { in: 45_000, pre: 180_000, post: 900_000 };

function readCache(id: string): { etag: string | null; body: EventDetails | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(`prognoz:event:${id}`) ?? "null") as { etag: string; body: EventDetails } | null;
    return { etag: raw?.etag ?? null, body: raw?.body ?? null };
  } catch {
    return { etag: null, body: null };
  }
}

/**
 * Карточка события: при повторном открытии сразу показывает кэш из localStorage,
 * опрашивает /api/event/[id] по статусу и с If-None-Match (при 304 состояние не трогаем).
 * Опрос ставится на паузу, когда вкладка скрыта, и форсится один раз при возврате.
 */
export function useEventDetails(id: string, initial: EventDetails): EventDetails {
  const [m, setM] = useState(initial);
  const etagRef = useRef<string | null>(null);
  const stateRef = useRef(initial.ev.state);
  stateRef.current = m.ev.state;

  useEffect(() => {
    let alive = true;
    etagRef.current = readCache(id).etag;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      const headers: Record<string, string> = {};
      if (etagRef.current) headers["If-None-Match"] = etagRef.current;
      fetch(`/api/event/${encodeURIComponent(id)}`, { headers })
        .then(async (r) => {
          if (r.status === 304) return;
          if (!r.ok) return;
          const j = (await r.json()) as EventDetails;
          if (!alive) return;
          etagRef.current = r.headers.get("etag");
          setM(j);
          try {
            localStorage.setItem(`prognoz:event:${id}`, JSON.stringify({ etag: etagRef.current, body: j }));
          } catch {
            // хранилище переполнено — работаем без кэша
          }
        })
        .catch(() => {});
    };
    if (!initial.ready) load();
    const t = setInterval(load, POLL_MS[stateRef.current] ?? 180_000);
    const wake = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, initial.ready, m.ev.state]);

  return m;
}
