const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", ...o });
const T = f({ hour: "2-digit", minute: "2-digit" });
const D = f({ day: "2-digit", month: "2-digit" });
const L = f({ weekday: "long", day: "numeric", month: "long" });

export const fmtTime = (t: number) => T.format(t);
export const fmtDay = (t: number) => D.format(t);
export const fmtLong = (t: number) => {
  const s = L.format(t);
  return s[0].toUpperCase() + s.slice(1);
};
export const pct = (p: number) => `${Math.round(p * 100)}%`;
/**
 * Минимальный коэффициент, который показываем в событиях.
 * Ни букмекерский, ни модельный кф ниже 1.2 не показываем никогда.
 */
export const MIN_COEF = 1.2;
/** Коэффициент, который увидит пользователь: букмекерский, а если его нет — модельный. */
export const shownCoef = (odds?: number | null, fair?: number | null): number | null => odds ?? fair ?? null;
/** Коэффициент можно показывать, только если он не ниже MIN_COEF. */
export const coefOk = (odds?: number | null, fair?: number | null) => (shownCoef(odds, fair) ?? 0) >= MIN_COEF;
/** «1.22» или null, если кф ниже 1.2 — тогда строку с кф не выводим вовсе. */
export const coefText = (odds?: number | null, fair?: number | null): string | null => {
  const c = shownCoef(odds, fair);
  return c != null && c >= MIN_COEF ? c.toFixed(2) : null;
};
export const money = (n: number) => `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ₽`;
export const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${money(Math.abs(n))}`;
export function plural(n: number, one: string, few: string, many: string) {
  const [a, b] = [n % 10, n % 100];
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
}
