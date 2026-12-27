import type { ProbTier } from "./types";

export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const LIQUIPEDIA_UA = "PrognozApp/1.0 (sports analytics aggregator; contact: admin@prognoz.app)";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

const GAP: Record<string, number> = {
  "46.flashscore.ninja": 280,
  "2.flashscore.ninja": 320,
  "global.ds.lsapp.eu": 250,
  "khl.api.webcaster.pro": 450,
  "api-web.nhle.com": 450,
  "site.api.espn.com": 220,
  "site.web.api.espn.com": 400,
  "www.flashscorekz.com": 260,
  "api.opendota.com": 1100,
  "api.the-odds-api.com": 750,
  // Консервативный интервал: в Free указано не больше 30 запросов в минуту на ключ.
  "moviodds.com": 2_100,
  // LiveTennisAPI FREE: не больше 30 запросов в минуту на ключ.
  "api.livetennisapi.com": 2_100,
  // Правила Liquipedia: отрисовка страницы раз в 30 с, обычный запрос раз в 2 с
  "liquipedia.net": 31_000,
  "liquipedia-query": 2_100,
};
const nextAt = new Map<string, number>();
const blockedUntil = new Map<string, number>();
const blockedCode = new Map<string, number>();

export async function getText(
  url: string,
  o: { headers?: Record<string, string>; timeout?: number; retries?: number } = {},
): Promise<string> {
  return (await getRes(url, o)).text();
}

/** Запрос с паузами между обращениями к одному сайту и остановкой после 429/403. */
export async function getRes(
  url: string,
  o: { headers?: Record<string, string>; timeout?: number; retries?: number } = {},
): Promise<Response> {
  const host = new URL(url).host;
  const retries = o.retries ?? 1;
  let last: unknown;
  for (let i = 0; i <= retries; i++) {
    if ((blockedUntil.get(host) ?? 0) > Date.now()) throw new Error(`${host}: HTTP ${blockedCode.get(host) ?? 403}, пауза`);
    const now = Date.now();
    const slot = host === "liquipedia.net" && url.includes("action=query") ? "liquipedia-query" : host;
    const at = Math.max(now, nextAt.get(slot) ?? 0);
    nextAt.set(slot, at + (GAP[slot] ?? 500));
    if (at > now) await sleep(at - now);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, ...o.headers },
        signal: AbortSignal.timeout(o.timeout ?? 12_000),
        cache: "no-store",
      });
      if (res.status === 429 || res.status === 403) {
        blockedUntil.set(host, Date.now() + 90_000);
        blockedCode.set(host, res.status);
        throw new Error(`${host}: HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`${host}: HTTP ${res.status}`);
      return res;
    } catch (e) {
      last = e;
      if (i < retries) await sleep(650 * (i + 1));
    }
  }
  throw last;
}

export const getJson = async <T>(url: string, o?: Parameters<typeof getText>[1]) => JSON.parse(await getText(url, o)) as T;

export const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zа-я0-9]/g, "");

export function initials(name: string): string {
  const w = name.replace(/[^\p{L}\p{N} ]/gu, " ").split(" ").filter(Boolean);
  if (!w.length) return "?";
  return (w.length === 1 ? w[0].slice(0, 3) : w[0][0] + w[w.length - 1][0]).toUpperCase();
}

/** Нейтральный флаг ATP/WTA/ITF («Мир») — аккуратный SVG-значок тура, чтобы у нейтральных теннисистов всегда был бейдж. */
export const NEUTRAL_TOUR_FLAG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 24"><rect width="36" height="24" rx="3" fill="#1e293b" stroke="#64748b" stroke-width="1.5"/><circle cx="18" cy="12" r="7" fill="none" stroke="#94a3b8" stroke-width="1.4"/><ellipse cx="18" cy="12" rx="3.4" ry="7" fill="none" stroke="#94a3b8" stroke-width="1.2"/><path d="M11 12h14" stroke="#94a3b8" stroke-width="1.2"/></svg>`,
  );

const COUNTRY_MAP = (() => {
  const m = new Map<string, string>();
  const cleanKey = (s: string) =>
    s
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[.'’«»"()]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  // Автогенерация всех 250 стран мира на русском и английском через встроенный Intl.DisplayNames
  try {
    const ru = new Intl.DisplayNames(["ru"], { type: "region" });
    const en = new Intl.DisplayNames(["en"], { type: "region" });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const a of letters) {
      for (const b of letters) {
        const code = `${a}${b}`;
        const lower = code.toLowerCase();
        const rName = ru.of(code);
        const eName = en.of(code);
        if (rName && rName !== code) m.set(cleanKey(rName), lower);
        if (eName && eName !== code) m.set(cleanKey(eName), lower);
      }
    }
  } catch {
    // fallback aliases below cover major countries
  }

  // Спортивные и сокращённые названия Flashscore / IOC / FIFA / ATP / WTA
  const aliases: Record<string, string> = {
    россия: "ru", rf: "ru", rus: "ru",
    сша: "us", usa: "us", "соединенные штаты": "us",
    великобритания: "gb", британия: "gb", gbr: "gb", uk: "gb",
    англия: "gb-eng", england: "gb-eng", eng: "gb-eng",
    шотландия: "gb-sct", scotland: "gb-sct", sco: "gb-sct",
    уэльс: "gb-wls", wales: "gb-wls", wal: "gb-wls",
    "северная ирландия": "gb-nir", "сев ирландия": "gb-nir", nir: "gb-nir",
    чехия: "cz", "чешская республика": "cz", cze: "cz",
    словакия: "sk", svk: "sk",
    словения: "si", slo: "si", svn: "si",
    хорватия: "hr", cro: "hr", hrv: "hr",
    сербия: "rs", srb: "rs",
    "босния и герцеговина": "ba", босния: "ba", bih: "ba",
    "северная македония": "mk", македония: "mk", mkd: "mk",
    черногория: "me", mne: "me",
    косово: "xk", kos: "xk",
    молдова: "md", молдавия: "md", mda: "md",
    беларусь: "by", белоруссия: "by", blr: "by",
    украина: "ua", ukr: "ua",
    казахстан: "kz", kaz: "kz",
    узбекистан: "uz", uzb: "uz",
    кыргызстан: "kg", киргизия: "kg", kgz: "kg",
    грузия: "ge", geo: "ge",
    армения: "am", arm: "am",
    азербайджан: "az", aze: "az",
    латвия: "lv", lat: "lv", lva: "lv",
    литва: "lt", ltu: "lt",
    эстония: "ee", est: "ee",
    германия: "de", фрг: "de", ger: "de", deu: "de",
    швейцария: "ch", sui: "ch", che: "ch",
    австрия: "at", aut: "at",
    нидерланды: "nl", голландия: "nl", ned: "nl", nld: "nl",
    бельгия: "be", bel: "be",
    франция: "fr", fra: "fr",
    испания: "es", esp: "es",
    италия: "it", ita: "it",
    португалия: "pt", por: "pt", prt: "pt",
    греция: "gr", gre: "gr", grc: "gr",
    турция: "tr", tur: "tr",
    польша: "pl", pol: "pl",
    венгрия: "hu", hun: "hu",
    румыния: "ro", rou: "ro", rom: "ro",
    болгария: "bg", bul: "bg", bgr: "bg",
    дания: "dk", den: "dk", dnk: "dk",
    швеция: "se", swe: "se",
    норвегия: "no", nor: "no",
    финляндия: "fi", fin: "fi",
    исландия: "is", isl: "is",
    ирландия: "ie", irl: "ie",
    кипр: "cy", cyp: "cy",
    мальта: "mt", mlt: "mt",
    монако: "mc", mon: "mc",
    люксембург: "lu", lux: "lu",
    андорра: "ad", and: "ad",
    албания: "al", alb: "al",
    израиль: "il", isr: "il",
    канада: "ca", can: "ca",
    мексика: "mx", mex: "mx",
    бразилия: "br", bra: "br",
    аргентина: "ar", arg: "ar",
    уругвай: "uy", uru: "uy",
    чили: "cl", chi: "cl", chl: "cl",
    колумбия: "co", col: "co",
    перу: "pe", per: "pe",
    эквадор: "ec", ecu: "ec",
    венесуэла: "ve", ven: "ve",
    парагвай: "py", par: "py",
    боливия: "bo", bol: "bo",
    "доминиканская республика": "do", доминикана: "do", dom: "do",
    "пуэрто рико": "pr", "пуэрто-рико": "pr", pur: "pr",
    ямайка: "jm", jam: "jm",
    австралия: "au", aus: "au",
    "новая зеландия": "nz", nzl: "nz",
    япония: "jp", jpn: "jp",
    китай: "cn", кнр: "cn", chn: "cn",
    "южная корея": "kr", "республика корея": "kr", корея: "kr", kor: "kr",
    "северная корея": "kp", кндр: "kp", prk: "kp",
    тайвань: "tw", "китайский тайбэй": "tw", "chinese taipei": "tw", tpe: "tw", twn: "tw",
    гонконг: "hk", hkg: "hk",
    сингапур: "sg", sgp: "sg", sin: "sg",
    таиланд: "th", tha: "th",
    индонезия: "id", ina: "id", idn: "id",
    малайзия: "my", mas: "my", mys: "my",
    филиппины: "ph", phi: "ph", phl: "ph",
    вьетнам: "vn", vie: "vn", vnm: "vn",
    индия: "in", ind: "in",
    пакистан: "pk", pak: "pk",
    иран: "ir", iri: "ir", irn: "ir",
    ирак: "iq", irq: "iq",
    оаэ: "ae", "объединенные арабские эмираты": "ae", uae: "ae",
    катар: "qa", qat: "qa",
    кувейт: "kw", kuw: "kw", kwt: "kw",
    бахрейн: "bh", bhr: "bh",
    "саудовская аравия": "sa", ksa: "sa", sau: "sa",
    иордания: "jo", jor: "jo",
    ливан: "lb", lbn: "lb",
    сирия: "sy", syr: "sy",
    египет: "eg", egy: "eg",
    марокко: "ma", mar: "ma",
    тунис: "tn", tun: "tn",
    алжир: "dz", alg: "dz", dza: "dz",
    "южная африка": "za", юар: "za", "south africa": "za", rsa: "za", zaf: "za",
    нигерия: "ng", nga: "ng", ngr: "ng",
    гана: "gh", gha: "gh",
    камерун: "cm", cmr: "cm",
    сенегал: "sn", sen: "sn",
    "кот д ивуар": "ci", "берег слоновой кости": "ci", "ivory coast": "ci", civ: "ci",
    мали: "ml", mli: "ml",
    "конго др": "cd", "др конго": "cd", "dr congo": "cd", cod: "cd",
    ангола: "ao", ang: "ao",
    зимбабве: "zw", zim: "zw",
    кения: "ke", ken: "ke",
  };
  for (const [k, v] of Object.entries(aliases)) m.set(cleanKey(k), v);
  return { map: m, cleanKey };
})();

/** URL флага страны через flagcdn.com по любому RU/EN названию, ISO/IOC коду или нейтральному статусу «Мир». */
export function countryFlagUrl(countryOrIso?: string | null): string | null {
  if (!countryOrIso) return null;
  const raw = countryOrIso.trim();
  if (!raw) return null;
  const k = COUNTRY_MAP.cleanKey(raw);
  if (k === "мир" || k === "world" || k === "international" || k === "нейтральный") {
    return NEUTRAL_TOUR_FLAG;
  }
  if (/^[a-z]{2}$/.test(k)) return `https://flagcdn.com/w40/${k}.png`;
  const iso = COUNTRY_MAP.map.get(k);
  return iso ? `https://flagcdn.com/w40/${iso}.png` : null;
}

/** 3-уровневая цветовая градация прогноза по вероятности захода: зелёный (≥75%), оранжевый (60–74%), красный (<60%). */
export function probTier(p: number): {
  tier: ProbTier;
  pillCls: string;
  dotCls: string;
  textCls: string;
  barCls: string;
  label: string;
} {
  if (p >= 0.75) {
    return {
      tier: "high",
      pillCls: "border-ok/45 bg-ok/14 text-fg shadow-[inset_0_0_14px_rgba(74,222,128,0.10)]",
      dotCls: "bg-ok",
      textCls: "text-ok",
      barCls: "bg-ok",
      label: "Высокий шанс",
    };
  }
  if (p >= 0.6) {
    return {
      tier: "mid",
      pillCls: "border-away/45 bg-away/14 text-fg shadow-[inset_0_0_14px_rgba(245,165,36,0.10)]",
      dotCls: "bg-away",
      textCls: "text-away",
      barCls: "bg-away",
      label: "Средний шанс",
    };
  }
  return {
    tier: "low",
    pillCls: "border-bad/45 bg-bad/14 text-fg shadow-[inset_0_0_14px_rgba(251,113,133,0.10)]",
    dotCls: "bg-bad",
    textCls: "text-bad",
    barCls: "bg-bad",
    label: "Повышенный риск",
  };
}

const PALETTE: [string, string][] = [
  ["#2563eb", "#93c5fd"],
  ["#dc2626", "#fca5a5"],
  ["#059669", "#6ee7b7"],
  ["#d97706", "#fcd34d"],
  ["#7c3aed", "#c4b5fd"],
  ["#0891b2", "#67e8f9"],
  ["#e11d48", "#fda4af"],
  ["#4f46e5", "#a5b4fc"],
];

export function teamPalette(name: string, isAway = false): { primary: string; secondary: string } {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const idx = (h + (isAway ? 3 : 0)) % PALETTE.length;
  const [primary, secondary] = PALETTE[idx];
  return { primary, secondary };
}
