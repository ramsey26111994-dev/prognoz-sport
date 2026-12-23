export async function register() {
  if (process.env.NEXT_RUNTIME === "edge" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { boot } = await import("./lib/engine");
  await boot().catch((e) => console.error("[прогноз] запуск:", e));
}
