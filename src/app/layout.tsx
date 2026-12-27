import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "./globals.css";
import { Shell } from "@/components/Shell";
import { VisitBeacon } from "@/components/VisitBeacon";
import { getSnapshot } from "@/lib/engine";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { default: "ПРОГНОЗ. Матчи, линии и расчёт", template: "%s · ПРОГНОЗ." },
  description: "Футбол, хоккей, баскетбол, теннис, волейбол и киберспорт: форма, составы, травмы, линии букмекеров и прогноз модели до начала матча.",
};
export const viewport: Viewport = { themeColor: "#0a0e12", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const initial = await getSnapshot(true);
  return (
    <html lang="ru">
      <body className="font-sans antialiased">
        <VisitBeacon />
        <Shell initial={initial}>{children}</Shell>
      </body>
    </html>
  );
}
