import type { Metadata } from "next";
import Link from "next/link";
import { TopPicks } from "@/components/TopPicks";
import { demoContext } from "./demo";

export const metadata: Metadata = { title: "Тест · Топ-3 линий" };

export default function OddsPreviewPage() {
  return (
    <div className="mx-auto max-w-[440px]">
      <div className="mb-2 flex items-center justify-between gap-2">
        <Link href="/" className="text-[12px] font-semibold text-mut hover:text-fg">
          ← Все матчи
        </Link>
        <span className="rounded-full border border-gold/35 bg-gold/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-gold">
          Тестовый режим
        </span>
      </div>

      <h1 className="sr-only">Тест: топ-3 линий от аналитики</h1>
      <TopPicks {...demoContext} />

      <p className="mt-1 text-center text-[10px] leading-relaxed text-gold/80">
        Демо-данные: названия, коэффициенты и проценты вымышлены.
      </p>
    </div>
  );
}
