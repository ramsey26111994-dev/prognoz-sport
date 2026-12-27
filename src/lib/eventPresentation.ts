import type { EvFull } from "./types";

/**
 * Keep a real SportScore photo instead of replacing it with the neutral tour
 * badge during sanitization. Flashscore keeps the existing ranks/flag policy:
 * its schedule feed can contain a transparent placeholder image.
 */
export function tennisFaces(e: EvFull): void {
  if (e.cat !== "tennis") return;
  if (e.source === "SportScore") {
    const usablePhoto = (photo: string | null | undefined) =>
      photo && !photo.startsWith("data:image/") ? photo : null;
    e.homeLogo = usablePhoto(e.ranks?.img?.[0]) ?? usablePhoto(e.homeLogo) ?? e.homeFlag ?? null;
    e.awayLogo = usablePhoto(e.ranks?.img?.[1]) ?? usablePhoto(e.awayLogo) ?? e.awayFlag ?? null;
    return;
  }
  e.homeLogo = e.ranks?.img?.[0] ?? e.homeFlag ?? null;
  e.awayLogo = e.ranks?.img?.[1] ?? e.awayFlag ?? null;
}
