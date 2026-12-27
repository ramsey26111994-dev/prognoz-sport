/** Хосты, откуда приложение уже получает публичные эмблемы, флаги и фото. */
export const IMAGE_PROXY_HOSTS = new Set([
  "static.flashscore.com",
  "a.espncdn.com",
  "flagcdn.com",
  "media.api-sports.io",
  "liquipedia.net",
]);

const LIQUIPEDIA_IMAGE_PATH = /^\/commons\/images\/[\w./%()'-]+\.(png|svg|jpg)$/i;

/** Старый относительный путь Liquipedia, который ещё использует kэш карточек. */
export function legacyLiquipediaPath(value: string): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("..") || !LIQUIPEDIA_IMAGE_PATH.test(value)) return null;
  return value;
}

/** Разрешённый абсолютный URL для server-side image proxy; никакого open proxy. */
export function externalImageUrl(value: string): URL | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    if (
      url.protocol !== "https:" ||
      !IMAGE_PROXY_HOSTS.has(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Same-origin fallback для известных CDN. Остальные URL остаются как были:
 * это не меняет данные источника и не превращает произвольный src в proxy.
 */
export function proxiedImageUrl(src: string | null | undefined): string | null {
  if (typeof src !== "string" || !src.trim()) return null;
  const legacy = legacyLiquipediaPath(src);
  if (legacy) return `/api/img?p=${encodeURIComponent(legacy)}`;
  const value = src.startsWith("//") ? `https:${src}` : src;
  const url = externalImageUrl(value) ?? (value.startsWith("http://") ? externalImageUrl(`https://${value.slice(7)}`) : null);
  return url ? `/api/img?p=${encodeURIComponent(url.toString())}` : src;
}
