import type { Leader } from "./types";

/** Имя игрока без регистра, диакритик, знаков и порядка слов. */
export const playerNameKey = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’.]/g, "")
    .split(/[^a-zа-я0-9]+/i)
    .filter((word) => word && !/^(jr|sr|ii|iii|iv|v)$/.test(word))
    .sort()
    .join(" ");

/**
 * Сопоставляет имена разных источников: «Nicolas Jackson», «N. Jackson» и
 * «Jackson, Nicolas». Полное совпадение ключей всегда предпочтительнее.
 */
export function samePlayerName(a: string, b: string): boolean {
  const x = playerNameKey(a).split(" ").filter(Boolean);
  const y = playerNameKey(b).split(" ").filter(Boolean);
  if (!x.length || !y.length) return false;
  if (playerNameKey(a) === playerNameKey(b)) return true;
  const common = x.filter((word) => word.length > 2 && y.includes(word));
  if (!common.length) return false;
  const [rx, ry] = [x.filter((word) => !common.includes(word)), y.filter((word) => !common.includes(word))];
  if (!rx.length || !ry.length) return common.length >= 2;
  return rx.some((w) =>
    ry.some((v) => {
      if (w === v) return true;
      if (w.length === 1 || v.length === 1) {
        const [initial, full] = w.length === 1 ? [w, v] : [v, w];
        return full.startsWith(initial);
      }
      return w.length > 1 && v.length > 1 && (w.startsWith(v) || v.startsWith(w));
    }),
  );
}

export interface LeaderPhotoCandidate {
  name: string;
  photo: string | null;
  flag?: string | null;
}

const hasPhoto = (photo: string | null): photo is string => typeof photo === "string" && photo.trim().length > 0;

/** Убирает повторы одного игрока, сохраняя первый statistik/category и добирая фото. */
export function uniqueLeaders(list: Leader[], max = 3): Leader[] {
  const out: Leader[] = [];
  for (const leader of list) {
    const old = out.find((x) => playerNameKey(x.name) === playerNameKey(leader.name) || samePlayerName(x.name, leader.name));
    if (!old) {
      out.push({ ...leader });
    } else {
      if (!hasPhoto(old.photo) && hasPhoto(leader.photo)) old.photo = leader.photo;
      if (!old.flag && leader.flag) old.flag = leader.flag;
    }
  }
  return out.slice(0, max);
}

/** Добирает отсутствующие фото из протоколов/заявок, не выдумывая URL. */
export function fillLeaderPhotos(list: Leader[], candidates: LeaderPhotoCandidate[]): Leader[] {
  return list.map((leader) => {
    const match = candidates.find(
      (candidate) =>
        hasPhoto(candidate.photo) &&
        (playerNameKey(candidate.name) === playerNameKey(leader.name) || samePlayerName(candidate.name, leader.name)),
    );
    if (!match) return leader;
    return {
      ...leader,
      photo: hasPhoto(leader.photo) ? leader.photo : match.photo,
      flag: leader.flag || match.flag || null,
    };
  });
}
