import type { Leader, Lineup } from "./types";

/** Имя игрока без регистра, диакритик, знаков и порядка слов. */
export const playerNameKey = (value: unknown): string =>
  String(value ?? "")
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
  const aKey = playerNameKey(a);
  const bKey = playerNameKey(b);
  const x = aKey.split(" ").filter(Boolean);
  const y = bKey.split(" ").filter(Boolean);
  if (!x.length || !y.length) return false;
  if (aKey === bKey) return true;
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
  number?: string | null;
  role?: string | null;
  /** Текущая заявка команды: номер здесь надёжнее, чем в старых протоколах. */
  current?: boolean;
}

const hasPhoto = (photo: string | null): photo is string => typeof photo === "string" && photo.trim().length > 0;
const numberKey = (value: unknown): string | null => {
  const text = String(value ?? "").trim().replace(/^#/, "");
  return /^\d+$/.test(text) ? text : null;
};

export function leaderNumber(leader: Leader): string | null {
  const fromField = numberKey(leader?.number);
  if (fromField) return fromField;
  const sub = typeof leader?.sub === "string" ? leader.sub : "";
  return numberKey(sub.match(/(?:№|#)\s*(\d+)/i)?.[1]);
}

/** Фото и номер текущего состава для добора аватарок без смены статистики лидеров. */
export function lineupPhotoCandidates(lineup: Lineup | null | undefined): LeaderPhotoCandidate[] {
  if (!lineup || typeof lineup !== "object") return [];
  const units = Array.isArray(lineup.units) ? lineup.units : [];
  const bench = Array.isArray(lineup.bench) ? lineup.bench : [];
  const players = [
    ...units.flatMap((unit) => (unit && Array.isArray(unit.rows) ? unit.rows.flat() : [])),
    ...bench,
  ].filter((player) => player && typeof player === "object" && typeof player.name === "string" && player.name.trim());
  return players.map((player) => ({
    name: player.name,
    photo: typeof player.photo === "string" && player.photo ? player.photo : null,
    flag: typeof player.flag === "string" && player.flag ? player.flag : null,
    number: player.number ?? null,
    role: player.role ?? null,
    current: true,
  }));
}

/** Убирает повторы одного игрока, сохраняя первый statistik/category и добирая фото. */
export function uniqueLeaders(list: Leader[], max = 3, matchNumber = false): Leader[] {
  const out: Leader[] = [];
  for (const leader of list) {
    if (!leader || typeof leader.name !== "string" || !leader.name.trim()) continue;
    const number = leaderNumber(leader);
    const old = out.find((x) => {
      const xKey = playerNameKey(x.name);
      const leaderKey = playerNameKey(leader.name);
      const named = Boolean(xKey && leaderKey) && (xKey === leaderKey || samePlayerName(x.name, leader.name));
      const oldNumber = leaderNumber(x);
      const compatibleNumber = Boolean(
        matchNumber &&
          number &&
          oldNumber &&
          number === oldNumber &&
          (!x.role || !leader.role || x.role === leader.role) &&
          (!x.flag || !leader.flag || x.flag === leader.flag),
      );
      return named || compatibleNumber;
    });
    if (!old) {
      out.push({ ...leader });
    } else {
      if (!hasPhoto(old.photo) && hasPhoto(leader.photo)) old.photo = leader.photo;
      if (!old.flag && leader.flag) old.flag = leader.flag;
      if (!old.number && leader.number) old.number = leader.number;
      if (!old.role && leader.role) old.role = leader.role;
    }
  }
  return out.slice(0, max);
}

/**
 * Добирает отсутствующие фото из протоколов/заявок, не выдумывая URL.
 * Имена могут быть на разных языках, поэтому при отсутствии совпадения используем
 * номер только внутри одного состава; неоднозначный старый номер не угадываем.
 */
export function fillLeaderPhotos(list: Leader[], candidates: LeaderPhotoCandidate[]): Leader[] {
  if (!Array.isArray(list)) return [];
  const withPhoto = (leader: Leader, match: LeaderPhotoCandidate): Leader => ({
    ...leader,
    photo: hasPhoto(leader.photo) ? leader.photo : match.photo,
    flag: leader.flag || match.flag || null,
    number: leader.number || match.number || null,
    role: leader.role || match.role || null,
  });
  const allCandidates = (Array.isArray(candidates) ? candidates : []).filter(
    (candidate) => candidate && typeof candidate.name === "string" && candidate.name.trim(),
  );
  const usableCandidates = allCandidates.filter((candidate) => hasPhoto(candidate.photo));
  return list
    .filter((leader) => leader && typeof leader.name === "string" && leader.name.trim())
    .map((leader) => {
      const number = leaderNumber(leader);
      const named = usableCandidates.find((candidate) => {
        const candidateNumber = numberKey(candidate.number);
        const exactName = playerNameKey(candidate.name) === playerNameKey(leader.name);
        const compatibleNumber = !number || !candidateNumber || number === candidateNumber;
        return exactName || (compatibleNumber && samePlayerName(candidate.name, leader.name));
      });
      if (named) return withPhoto(leader, named);

      if (!number) return leader;
      // Пустые фото тоже учитываем при проверке неоднозначности: один известный
      // URL среди нескольких записей номера ещё не доказывает принадлежность.
      const numbered = allCandidates.filter((candidate) => numberKey(candidate.number) === number);
      const numberedWithPhoto = numbered.filter((candidate) => hasPhoto(candidate.photo));
      if (!numberedWithPhoto.length) return leader;
      const onePhoto = (pool: LeaderPhotoCandidate[]) => new Set(pool.map((candidate) => candidate.photo)).size === 1;
      // Если все записи одного номера ссылаются на одно фото, это безопасный
      // fallback даже при разных языках имени.
      if (numberedWithPhoto.length === numbered.length && onePhoto(numberedWithPhoto)) return withPhoto(leader, numberedWithPhoto[0]);
      // Несколько разных фото под одним номером не дают права угадывать игрока.
      // Можно использовать только дополнительное совпадение роли/страны.
      const compatible = numbered.filter(
        (candidate) =>
          (!leader.role || !candidate.role || leader.role === candidate.role) &&
          (!leader.flag || !candidate.flag || leader.flag === candidate.flag),
      );
      const compatibleWithPhoto = compatible.filter((candidate) => hasPhoto(candidate.photo));
      if (compatibleWithPhoto.length === compatible.length && compatibleWithPhoto.length && onePhoto(compatibleWithPhoto))
        return withPhoto(leader, compatibleWithPhoto[0]);
      return leader;
    });
}
