export async function register() {
  if (process.env.NEXT_RUNTIME === "edge" || process.env.NEXT_PHASE === "phase-production-build") return;
  // Не ждём boot(): он тянет внешние источники до 22 с и тормозил бы каждый холодный старт.
  // Все маршруты сами делают await boot(), поэтому фоновая предзагрузка здесь безопасна.
  const { boot } = await import("./lib/engine");
  void boot().catch((e) => console.error("[прогноз] запуск:", e));
}
