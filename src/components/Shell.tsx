"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import type { ReactNode } from "react";
import type { Snapshot } from "@/lib/types";
import { DataProvider } from "./data";
import { IconBookmark, IconChart, IconGamepad, IconPulse } from "./icons";
import { SiteSearch } from "./SiteSearch";

const NAV = [
  { href: "/", label: "Спорт", icon: IconPulse },
  { href: "/esports", label: "Киберспорт", icon: IconGamepad },
  { href: "/stats", label: "Статистика", icon: IconChart },
  { href: "/saved", label: "Сохранённое", icon: IconBookmark },
];

function Header() {
  const path = usePathname();
  const on = (h: string) => (path.startsWith("/match") ? h === (path.includes("/fs-") ? "/" : "/esports") : h === path);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ink/95 backdrop-blur">
      <div className="mx-auto max-w-[1080px] px-3">
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 pt-2 lg:flex lg:h-14 lg:items-center lg:gap-6 lg:pt-0">
          <Link href="/" className="col-start-1 row-start-1 flex shrink-0 items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-line bg-panel text-lime">
              <IconPulse size={16} />
            </span>
            <span className="text-[16px] font-extrabold tracking-[0.02em]">
              ПРОГНОЗ<span className="text-lime">.</span>
            </span>
          </Link>
          <nav
            aria-label="Разделы"
            className="col-span-2 col-start-1 row-start-2 grid grid-cols-4 gap-1 py-2 sm:flex sm:justify-start sm:gap-1.5 lg:col-span-1 lg:col-start-auto lg:row-start-auto lg:py-0"
          >
            {NAV.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                aria-current={on(href) ? "page" : undefined}
                className={`flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl border text-[11px] font-semibold sm:h-9 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-3.5 sm:text-[13px] ${
                  on(href) ? "border-line2 bg-raise text-fg" : "border-transparent text-mut hover:text-fg"
                }`}
              >
                <Icon size={15} />
                {label}
              </Link>
            ))}
          </nav>
          <SiteSearch className="col-start-2 row-start-1 w-full max-w-[280px] justify-self-center lg:col-start-auto lg:row-start-auto lg:ml-auto lg:w-72 lg:max-w-none" />
        </div>
      </div>
    </header>
  );
}

export function Shell({ initial, children }: { initial: Snapshot; children: ReactNode }) {
  const path = usePathname();
  // Браузер восстанавливает горизонтальную прокрутку от прошлого (более широкого)
  // состояния страницы — при смене раздела сбрасываем её в ноль.
  useEffect(() => {
    if (window.scrollX !== 0) window.scrollTo(0, window.scrollY);
  }, [path]);
  return (
    <DataProvider initial={initial}>
      <Header />
      <main className="mx-auto min-h-[70dvh] max-w-[1080px] min-w-0 px-3 py-3">{children}</main>
      <footer className="mx-auto max-w-[1080px] px-3 pb-8 pt-4 text-[11.5px] text-mut2">
        18+ · Прогнозы — аналитическая оценка самообучающейся модели, а не гарантия выигрыша.
        {" · "}
        {/* Условия 5DollarFootballAPI требуют ссылку на источник при показе данных на бесплатном тарифе */}
        <a href="https://5dollarfootballapi.com" target="_blank" rel="noopener nofollow" className="underline hover:text-mut">
          Football data by 5DollarFootballAPI
        </a>
      </footer>
    </DataProvider>
  );
}
