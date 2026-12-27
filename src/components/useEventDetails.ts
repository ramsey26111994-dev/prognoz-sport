"use client";

import { useEffect, useRef, useState } from "react";
import type { Detail, Ev } from "@/lib/types";

export type EventDetails = { ev: Ev; detail: Detail; ready: boolean };

const POLL_MS: Record<string, number> = { in: 45_000, pre: 180_000, post: 900_000 };
const CACHE_VERSION = 2;

function readCache(id: string): { etag: string | null; body: EventDetails | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(`prognoz:event:${id}`) ?? "null") as {
      v?: number;
      etag: string | null;
      body: EventDetails | null;
    } | null;
    // Старый кэш мог сохранить пустые аватарки и дубли формы. Не даём ему
    // маскировать новый server-rendered payload после обновления карточки.
    if (raw?.v !== CACHE_VERSION) return { etag: null, body: null };
    return { etag: raw.etag ?? null, body: raw.body ?? null };
  } catch {
    return { etag: null, body: null };
  }
}

const warmed = new Set<string>();

/** Прогрев карточки по наведению: тянет /api/event/[id] в localStorage, чтобы клик открывал
 *  уже готовую карточку. Один раз за сессию на событие; при 304 ничего не трогаем. */
export function warmEventDetails(id: string) {
  if (warmed.has(id)) return;
  warmed.add(id);
  const headers: Record<string, string> = {};
  const { etag } = readCache(id);
  if (etag) headers["If-None-Match"] = etag;
  fetch(`/api/event/${encodeURIComponent(id)}`, { headers })
    .then(async (r) => {
      if (r.status !== 200) return;
      const j = (await r.json()) as EventDetails;
      try {
        localStorage.setItem(`prognoz:event:${id}`, JSON.stringify({ v: CACHE_VERSION, etag: r.headers.get("etag"), body: j }));
      } catch {
        // хранилище переполнено — работаем без кэша
      }
    })
    .catch(() => {});
}

/**
 * Карточка события: при повторном открытии сразу показывает кэш из localStorage,
 * опрашивает /api/event/[id] по статусу и с If-None-Match (при 304 состояние не трогаем).
 * Опрос ставится на паузу, когда вкладка скрыта, и форсится один раз при возврате.
 */
export function useEventDetails(id: string, initial: EventDetails): EventDetails {
  // Повторное открытие / прогрев по наведению: сразу рендерим сохранённую карточку,
  // а свежие данные догружает опрос ниже.
  const [m, setM] = useState<EventDetails>(() => {
    const cached = readCache(id).body;
    if (!cached || cached.ev.key !== id) return initial;
    // Если сервер уже отдал полный свежий payload, не маскируем его старым
    // localStorage. Незавершённый initial можно сразу дополнить кэшем.
    if (initial.ready && (cached.detail?.at ?? 0) < (initial.detail?.at ?? 0)) return initial;
    return cached;
  });
  const etagRef = useRef<string | null>(null);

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
            localStorage.setItem(`prognoz:event:${id}`, JSON.stringify({ v: CACHE_VERSION, etag: etagRef.current, body: j }));
          } catch {
            // хранилище переполнено — работаем без кэша
          }
        })
        .catch(() => {});
    };
    if (!initial.ready) load();
    const t = setInterval(load, POLL_MS[m.ev.state] ?? 180_000);
    const wake = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [id, initial.ready, m.ev.state]);

  return m;
}
