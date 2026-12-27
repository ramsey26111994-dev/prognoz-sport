"use client";

import { useEffect } from "react";

/** Тихий маячок визита: один запрос на загрузку страницы, fire-and-forget. */
export function VisitBeacon() {
  useEffect(() => {
    try {
      if (navigator.sendBeacon) navigator.sendBeacon("/api/visit", "");
      else fetch("/api/visit", { method: "POST", keepalive: true }).catch(() => {});
    } catch {
      // без счётчика сайт работает как обычно
    }
  }, []);
  return null;
}
