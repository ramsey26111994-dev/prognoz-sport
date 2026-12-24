import { Card } from "@/components/ui";

/** Скелетон карточки матча: навигация не «замирает», пока сервер собирает детальную аналитику. */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Загрузка матча">
      <Card className="mb-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="h-6 w-2/5 animate-pulse rounded-lg bg-panel2" />
          <div className="h-8 w-16 animate-pulse rounded-lg bg-panel2" />
          <div className="h-6 w-2/5 animate-pulse rounded-lg bg-panel2" />
        </div>
      </Card>
      <div className="gap-3 lg:columns-2">
        <Card className="mb-3 animate-pulse p-3">
          <div className="h-3 w-1/3 rounded bg-panel2" />
          <div className="mt-3 h-24 rounded-xl bg-panel2" />
        </Card>
        <Card className="mb-3 animate-pulse p-3">
          <div className="h-3 w-1/3 rounded bg-panel2" />
          <div className="mt-3 space-y-2">
            <div className="h-11 rounded-xl bg-panel2" />
            <div className="h-11 rounded-xl bg-panel2" />
            <div className="h-11 rounded-xl bg-panel2" />
          </div>
        </Card>
        <Card className="mb-3 animate-pulse p-3">
          <div className="h-3 w-1/3 rounded bg-panel2" />
          <div className="mt-3 h-20 rounded-xl bg-panel2" />
        </Card>
      </div>
    </div>
  );
}
