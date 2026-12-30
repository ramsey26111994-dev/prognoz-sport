import type { Cat, KitPattern, TeamColors } from "./types";

/**
 * Real club kit identity for the leagues the lineup board covers most:
 * football top-5 (England, Spain, Italy, Germany, France), NHL, KHL and NBA.
 *
 * A photographic manufacturer kit per club/season cannot be sourced reliably
 * for free across all of these leagues, so kits are rendered in the club's
 * actual home colours with its signature pattern (stripes, hoops, sash,
 * contrasting sleeves, chest band, halves…). Registration is by team name in
 * both the English (ESPN/API-Football) and Russian (Flashscore) spellings,
 * optionally scoped by sport category for city names shared across leagues
 * (e.g. «Лос-Анджелес» in hockey vs basketball).
 *
 * Lookup priority in resolveTeamColors: this registry → ESPN team colour →
 * neutral hash palette (only outside the registered leagues).
 */

type KitEntry = [cat: Cat, primary: string, secondary: string, pattern: KitPattern, ...aliases: string[]];

export const KIT_ENTRIES: KitEntry[] = [
  // ---------- Англия · Premier League ----------
  ["football", "#EF0107", "#FFFFFF", "sleeves", "Arsenal", "Арсенал"],
  ["football", "#670E36", "#95BFE5", "sleeves", "Aston Villa", "Астон Вилла"],
  ["football", "#DA291C", "#000000", "stripes", "Bournemouth", "AFC Bournemouth", "Борнмут"],
  ["football", "#E30613", "#000000", "stripes", "Brentford", "Брентфорд"],
  ["football", "#0057B8", "#FFFFFF", "stripes", "Brighton", "Brighton & Hove Albion", "Брайтон"],
  ["football", "#6C1D45", "#99D4DF", "sleeves", "Burnley", "Бёрнли", "Бернли"],
  ["football", "#034694", "#FFFFFF", "plain", "Chelsea", "Челси"],
  ["football", "#1B458F", "#C4122E", "stripes", "Crystal Palace", "Кристал Пэлас"],
  ["football", "#003399", "#FFFFFF", "plain", "Everton", "Эвертон"],
  ["football", "#000000", "#FFFFFF", "plain", "Fulham", "Фулхэм"],
  ["football", "#3A64A3", "#FFFFFF", "plain", "Ipswich Town", "Ipswich", "Ипсвич"],
  ["football", "#FFFFFF", "#1B458F", "plain", "Leeds United", "Leeds", "Лидс"],
  ["football", "#003090", "#FFFFFF", "plain", "Leicester City", "Leicester", "Лестер"],
  ["football", "#C8102E", "#FFFFFF", "plain", "Liverpool", "Ливерпуль"],
  ["football", "#6CABDD", "#FFFFFF", "plain", "Manchester City", "Man City", "Манчестер Сити"],
  ["football", "#DA291C", "#FFFFFF", "plain", "Manchester United", "Man United", "Манчестер Юнайтед"],
  ["football", "#000000", "#FFFFFF", "stripes", "Newcastle United", "Newcastle", "Ньюкасл", "Ньюкасл Юнайтед"],
  ["football", "#DD0000", "#FFFFFF", "plain", "Nottingham Forest", "Nottm Forest", "Ноттингем Форест"],
  ["football", "#D71920", "#FFFFFF", "stripes", "Southampton", "Саутгемптон"],
  ["football", "#EB172B", "#FFFFFF", "stripes", "Sunderland", "Сандерленд"],
  ["football", "#FFFFFF", "#132257", "plain", "Tottenham Hotspur", "Tottenham", "Тоттенхэм"],
  ["football", "#7A263A", "#1BB1E7", "sleeves", "West Ham United", "West Ham", "Вест Хэм"],
  ["football", "#FDB913", "#231F20", "plain", "Wolverhampton Wanderers", "Wolves", "Вулверхэмптон", "Вулвз"],

  // ---------- Испания · La Liga ----------
  ["football", "#005CA9", "#FFFFFF", "stripes", "Alaves", "Deportivo Alaves", "Алавес"],
  ["football", "#EE2523", "#FFFFFF", "stripes", "Athletic Bilbao", "Athletic Club", "Атлетик Бильбао"],
  ["football", "#CB3524", "#FFFFFF", "stripes", "Atletico Madrid", "Атлетико Мадрид"],
  ["football", "#A50044", "#004D98", "stripes", "Barcelona", "FC Barcelona", "Барселона"],
  ["football", "#6CAEDD", "#FFFFFF", "stripes", "Celta Vigo", "Celta", "Сельта"],
  ["football", "#0070AF", "#FFFFFF", "stripes", "Espanyol", "Эспаньол"],
  ["football", "#005999", "#FFFFFF", "plain", "Getafe", "Хетафе"],
  ["football", "#CD2534", "#FFFFFF", "stripes", "Girona", "Жирона"],
  ["football", "#FFD100", "#0057A8", "plain", "Las Palmas", "Лас-Пальмас"],
  ["football", "#006ECF", "#FFFFFF", "stripes", "Leganes", "Леганес"],
  ["football", "#E20613", "#000000", "plain", "Mallorca", "Мальорка"],
  ["football", "#D00027", "#001E96", "plain", "Osasuna", "Осасуна"],
  ["football", "#FFFFFF", "#E20613", "sash", "Rayo Vallecano", "Райо Вальекано"],
  ["football", "#00954C", "#FFFFFF", "stripes", "Real Betis", "Бетис", "Реал Бетис"],
  ["football", "#FFFFFF", "#C9A227", "plain", "Real Madrid", "Реал Мадрид"],
  ["football", "#0067B1", "#FFFFFF", "stripes", "Real Sociedad", "Реал Сосьедад"],
  ["football", "#F01414", "#FFFFFF", "plain", "Sevilla", "Севилья"],
  ["football", "#FFFFFF", "#231F20", "plain", "Valencia", "Валенсия"],
  ["football", "#6C3FA0", "#FFFFFF", "stripes", "Valladolid", "Реал Вальядолид", "Вальядолид"],
  ["football", "#FFD200", "#005187", "plain", "Villarreal", "Вильярреал"],

  // ---------- Италия · Serie A ----------
  ["football", "#1E71B8", "#000000", "stripes", "Atalanta", "Аталанта"],
  ["football", "#9B1B1B", "#003DA5", "stripes", "Bologna", "Болонья"],
  ["football", "#8A1538", "#003DA5", "halves", "Cagliari", "Кальяри"],
  ["football", "#005EB8", "#FFFFFF", "plain", "Como", "Комо"],
  ["football", "#C8102E", "#FFFFFF", "stripes", "Cremonese", "Кремонезе"],
  ["football", "#582C83", "#FFFFFF", "plain", "Fiorentina", "Фиорентина"],
  ["football", "#ED1C24", "#003DA5", "halves", "Genoa", "Дженоа"],
  ["football", "#FCE300", "#003DA5", "stripes", "Hellas Verona", "Verona", "Верона", "Эллас Верона"],
  ["football", "#005BBB", "#000000", "stripes", "Inter", "Inter Milan", "Интер"],
  ["football", "#000000", "#FFFFFF", "stripes", "Juventus", "Ювентус"],
  ["football", "#87D8F7", "#00468C", "plain", "Lazio", "Лацио"],
  ["football", "#FFD200", "#ED1C24", "stripes", "Lecce", "Лечче"],
  ["football", "#FB090B", "#000000", "stripes", "Milan", "AC Milan", "Милан"],
  ["football", "#E30613", "#FFFFFF", "stripes", "Monza", "Монца"],
  ["football", "#12A0D7", "#FFFFFF", "plain", "Napoli", "Наполи"],
  ["football", "#FFFFFF", "#F2A900", "cross", "Parma", "Парма"],
  ["football", "#003DA5", "#000000", "stripes", "Pisa", "Пиза"],
  ["football", "#8E1F2F", "#F0BC42", "plain", "Roma", "Рома"],
  ["football", "#0067AC", "#FFFFFF", "band", "Sampdoria", "Сампдория"],
  ["football", "#009A44", "#000000", "stripes", "Sassuolo", "Сассуоло"],
  ["football", "#6E1423", "#FFFFFF", "plain", "Torino", "Торино"],
  ["football", "#FFFFFF", "#000000", "stripes", "Udinese", "Удинезе"],

  // ---------- Германия · Bundesliga ----------
  ["football", "#BA0C2F", "#007A33", "plain", "Augsburg", "Аугсбург"],
  ["football", "#E32221", "#000000", "plain", "Bayer Leverkusen", "Leverkusen", "Байер Леверкузен", "Байер"],
  ["football", "#DC052D", "#FFFFFF", "plain", "Bayern Munich", "Bayern", "Бавария"],
  ["football", "#00539F", "#8BB8E8", "stripes", "Bochum", "Бохум"],
  ["football", "#FDE100", "#000000", "plain", "Borussia Dortmund", "Dortmund", "Боруссия Дортмунд"],
  ["football", "#FFFFFF", "#000000", "stripes", "Borussia Mochengladbach", "Borussia Monchengladbach", "Mochengladbach", "Боруссия Мёнхенгладбах"],
  ["football", "#E1000F", "#000000", "plain", "Eintracht Frankfurt", "Frankfurt", "Айнтрахт Франкфурт"],
  ["football", "#E32219", "#000000", "stripes", "Freiburg", "Фрайбург"],
  ["football", "#FFFFFF", "#00539F", "plain", "Hamburg", "Hamburger SV", "Гамбург"],
  ["football", "#E30613", "#00539F", "stripes", "Heidenheim", "Хайденхайм"],
  ["football", "#1965B1", "#FFFFFF", "plain", "Hoffenheim", "Хоффенхайм"],
  ["football", "#ED1200", "#FFFFFF", "plain", "FC Koln", "1 FC Koln", "Koln", "Кёльн", "Кельн"],
  ["football", "#D2002E", "#FFFFFF", "plain", "Mainz", "Mainz 05", "Майнц"],
  ["football", "#FFFFFF", "#DD0141", "plain", "RB Leipzig", "Leipzig", "РБ Лейпциг"],
  ["football", "#4B2E2B", "#FFFFFF", "plain", "St Pauli", "Санкт-Паули"],
  ["football", "#FFFFFF", "#E2001A", "band", "Stuttgart", "Штутгарт"],
  ["football", "#D2002E", "#FFFFFF", "plain", "Union Berlin", "Унион Берлин"],
  ["football", "#009A3D", "#FFFFFF", "sleeves", "Werder Bremen", "Werder", "Вердер"],
  ["football", "#65B500", "#FFFFFF", "plain", "Wolfsburg", "Вольфсбург"],

  // ---------- Франция · Ligue 1 ----------
  ["football", "#000000", "#FFFFFF", "stripes", "Angers", "Анже"],
  ["football", "#FFFFFF", "#00539F", "stripes", "Auxerre", "Осер"],
  ["football", "#D2002E", "#FFFFFF", "stripes", "Brest", "Брест"],
  ["football", "#061E64", "#B0D2F0", "stripes", "Le Havre", "Гавр"],
  ["football", "#F2A900", "#D71920", "stripes", "Lens", "Ланс"],
  ["football", "#C8102E", "#FFFFFF", "stripes", "Lille", "Лилль"],
  ["football", "#FFFFFF", "#C8102E", "band", "Lyon", "Olympique Lyon", "Лион"],
  ["football", "#2FAEE0", "#FFFFFF", "plain", "Marseille", "Марсель"],
  ["football", "#6E1423", "#FFFFFF", "plain", "Metz", "Мец"],
  ["football", "#E63312", "#FFFFFF", "halves", "Monaco", "Монако"],
  ["football", "#F2A900", "#007A33", "stripes", "Nantes", "Нант"],
  ["football", "#000000", "#E30613", "stripes", "Nice", "Ницца"],
  ["football", "#00539F", "#FFFFFF", "stripes", "Paris FC", "Пари ФК"],
  ["football", "#004170", "#DA291C", "band", "Paris Saint-Germain", "PSG", "ПСЖ"],
  ["football", "#E2001A", "#000000", "stripes", "Rennes", "Ренн"],
  ["football", "#005EB8", "#FFFFFF", "plain", "Strasbourg", "Страсбур"],
  ["football", "#6C1D45", "#FFFFFF", "plain", "Toulouse", "Тулуза"],

  // ---------- Хоккей · NHL ----------
  ["hockey", "#000000", "#F47A38", "plain", "Anaheim Ducks", "Анахайм"],
  ["hockey", "#000000", "#FFB81C", "plain", "Boston Bruins", "Бостон"],
  ["hockey", "#003087", "#FFB81C", "plain", "Buffalo Sabres", "Баффало"],
  ["hockey", "#C8102E", "#F5A800", "plain", "Calgary Flames", "Калгари"],
  ["hockey", "#CC0000", "#000000", "plain", "Carolina Hurricanes", "Каролина"],
  ["hockey", "#CF0A2C", "#000000", "plain", "Chicago Blackhawks", "Чикаго"],
  ["hockey", "#6F263D", "#236192", "plain", "Colorado Avalanche", "Колорадо"],
  ["hockey", "#002654", "#CE1126", "plain", "Columbus Blue Jackets", "Коламбус"],
  ["hockey", "#006847", "#C4CED4", "plain", "Dallas Stars", "Даллас"],
  ["hockey", "#CE1126", "#FFFFFF", "plain", "Detroit Red Wings", "Детройт"],
  ["hockey", "#FF4C00", "#003594", "plain", "Edmonton Oilers", "Эдмонтон"],
  ["hockey", "#C8102E", "#041E42", "plain", "Florida Panthers", "Флорида"],
  ["hockey", "#111111", "#A2AAAD", "plain", "Los Angeles Kings", "Лос-Анджелес Кингз"],
  ["hockey", "#154734", "#A6192E", "plain", "Minnesota Wild", "Миннесота"],
  ["hockey", "#AF1E2D", "#001F5B", "plain", "Montreal Canadiens", "Монреаль"],
  ["hockey", "#FFB81C", "#041E42", "plain", "Nashville Predators", "Нэшвилл"],
  ["hockey", "#CE1126", "#000000", "plain", "New Jersey Devils", "Нью-Джерси"],
  ["hockey", "#00539B", "#F47A38", "plain", "New York Islanders", "Айлендерс"],
  ["hockey", "#0038A8", "#CE1126", "plain", "New York Rangers", "Рейнджерс"],
  ["hockey", "#C8102E", "#000000", "plain", "Ottawa Senators", "Оттава"],
  ["hockey", "#F4793E", "#000000", "plain", "Philadelphia Flyers", "Филадельфия Флайерз"],
  ["hockey", "#000000", "#FCB514", "plain", "Pittsburgh Penguins", "Питтсбург"],
  ["hockey", "#006D75", "#000000", "plain", "San Jose Sharks", "Сан-Хосе"],
  ["hockey", "#001628", "#68B8C6", "plain", "Seattle Kraken", "Сиэтл"],
  ["hockey", "#002F87", "#FCB514", "plain", "St Louis Blues", "Сент-Луис"],
  ["hockey", "#00205B", "#FFFFFF", "plain", "Tampa Bay Lightning", "Тампа-Бэй"],
  ["hockey", "#003E7E", "#FFFFFF", "plain", "Toronto Maple Leafs", "Торонто"],
  ["hockey", "#6CACE4", "#FFFFFF", "plain", "Utah Mammoth", "Utah Hockey Club", "Юта"],
  ["hockey", "#00205B", "#00843D", "plain", "Vancouver Canucks", "Ванкувер"],
  ["hockey", "#333F42", "#B4975A", "plain", "Vegas Golden Knights", "Вегас"],
  ["hockey", "#C8102E", "#041E42", "plain", "Washington Capitals", "Вашингтон Кэпиталз"],
  ["hockey", "#041E42", "#AC162C", "plain", "Winnipeg Jets", "Виннипег"],

  // ---------- Хоккей · КХЛ ----------
  ["hockey", "#006341", "#FFFFFF", "plain", "Ak Bars Kazan", "Ak Bars", "Ак Барс"],
  ["hockey", "#000000", "#C8102E", "plain", "Avangard Omsk", "Avangard", "Авангард"],
  ["hockey", "#111111", "#D4AF37", "plain", "Avtomobilist Yekaterinburg", "Avtomobilist", "Автомобилист"],
  ["hockey", "#00539F", "#CE1126", "plain", "Admiral Vladivostok", "Admiral", "Адмирал"],
  ["hockey", "#003DA5", "#FFFFFF", "plain", "Amur Khabarovsk", "Amur", "Амур"],
  ["hockey", "#0090D4", "#FFFFFF", "plain", "Barys Astana", "Barys", "Барыс"],
  ["hockey", "#C8102E", "#000000", "plain", "Vityaz Podmoskovie", "Vityaz", "Витязь"],
  ["hockey", "#00539F", "#FFFFFF", "plain", "Dinamo Minsk", "Dynamo Minsk", "Динамо Минск", "Минск"],
  ["hockey", "#00539F", "#FFFFFF", "plain", "Dynamo Moscow", "Динамо Москва"],
  ["hockey", "#00539F", "#FFFFFF", "plain", "Lada Togliatti", "Lada", "Лада"],
  ["hockey", "#C8102E", "#FFFFFF", "plain", "Lokomotiv Yaroslavl", "Lokomotiv", "Локомотив"],
  ["hockey", "#003DA5", "#C8102E", "plain", "Metallurg Magnitogorsk", "Metallurg Mg", "Металлург Магнитогорск", "Металлург"],
  ["hockey", "#00539F", "#F5A800", "plain", "Neftekhimik Nizhnekamsk", "Neftekhimik", "Нефтехимик"],
  ["hockey", "#007A33", "#FFFFFF", "plain", "Salavat Yulaev Ufa", "Salavat Yulaev", "Салават Юлаев"],
  ["hockey", "#004B8D", "#FFFFFF", "plain", "Severstal Cherepovets", "Severstal", "Северсталь"],
  ["hockey", "#003DA5", "#C8102E", "plain", "SKA Saint Petersburg", "SKA", "СКА"],
  ["hockey", "#CE1126", "#FFFFFF", "plain", "Spartak Moscow", "Spartak", "Спартак"],
  ["hockey", "#00539F", "#FFFFFF", "plain", "Torpedo Nizhny Novgorod", "Torpedo", "Торпедо"],
  ["hockey", "#111111", "#FFFFFF", "plain", "Traktor Chelyabinsk", "Traktor", "Трактор"],
  ["hockey", "#C8102E", "#003DA5", "plain", "CSKA Moscow", "CSKA", "ЦСКА"],
  ["hockey", "#003DA5", "#FDB913", "plain", "HC Sochi", "Sochi", "Сочи"],
  ["hockey", "#00539F", "#FFFFFF", "plain", "Sibir Novosibirsk", "Sibir", "Сибирь"],
  ["hockey", "#C8102E", "#FDB913", "plain", "Kunlun Red Star", "Shanghai Dragons", "Куньлунь", "Шанхай Дрэгонз"],

  // ---------- Баскетбол · NBA ----------
  ["basketball", "#E03A3E", "#FDB927", "plain", "Atlanta Hawks", "Атланта Хокс"],
  ["basketball", "#007A33", "#FFFFFF", "plain", "Boston Celtics", "Бостон Селтикс"],
  ["basketball", "#000000", "#FFFFFF", "plain", "Brooklyn Nets", "Бруклин Нетс"],
  ["basketball", "#1D1160", "#00788C", "plain", "Charlotte Hornets", "Шарлотт Хорнетс"],
  ["basketball", "#CE1141", "#000000", "plain", "Chicago Bulls", "Чикаго Буллз"],
  ["basketball", "#860038", "#FDBB30", "plain", "Cleveland Cavaliers", "Кливленд Кавальерс"],
  ["basketball", "#00538C", "#B8C4CA", "plain", "Dallas Mavericks", "Даллас Маверикс"],
  ["basketball", "#0E2240", "#FEC524", "plain", "Denver Nuggets", "Денвер Наггетс"],
  ["basketball", "#C8102E", "#1D42BA", "plain", "Detroit Pistons", "Детройт Пистонс"],
  ["basketball", "#1D428A", "#FFC72C", "plain", "Golden State Warriors", "Голден Стэйт Уорриорз"],
  ["basketball", "#CE1141", "#000000", "plain", "Houston Rockets", "Хьюстон Рокетс"],
  ["basketball", "#002D62", "#FDBB30", "plain", "Indiana Pacers", "Индиана Пейсерз"],
  ["basketball", "#C8102E", "#1D428A", "plain", "Los Angeles Clippers", "LA Clippers", "Лос-Анджелес Клипперс"],
  ["basketball", "#552583", "#FDB927", "plain", "Los Angeles Lakers", "LA Lakers", "Лос-Анджелес Лейкерс"],
  ["basketball", "#12173F", "#5D76A9", "plain", "Memphis Grizzlies", "Мемфис Гриззлис"],
  ["basketball", "#98002E", "#F9A01B", "plain", "Miami Heat", "Майами Хит"],
  ["basketball", "#00471B", "#EEE1C6", "plain", "Milwaukee Bucks", "Милуоки Бакс"],
  ["basketball", "#0C2340", "#236192", "plain", "Minnesota Timberwolves", "Миннесота Тимбервулвз"],
  ["basketball", "#0C2340", "#C8102E", "plain", "New Orleans Pelicans", "Нью-Орлеан Пеликанс"],
  ["basketball", "#F58426", "#006BB6", "plain", "New York Knicks", "Нью-Йорк Никс"],
  ["basketball", "#007AC1", "#EF3B24", "plain", "Oklahoma City Thunder", "Оклахома-Сити Тандер"],
  ["basketball", "#0077C0", "#000000", "plain", "Orlando Magic", "Орландо Мэджик"],
  ["basketball", "#006BB6", "#ED174C", "plain", "Philadelphia 76ers", "Филадельфия Севенти Сиксерз"],
  ["basketball", "#1D1160", "#E56020", "plain", "Phoenix Suns", "Финикс Санз"],
  ["basketball", "#E03A3E", "#000000", "plain", "Portland Trail Blazers", "Портленд Трэйл Блейзерс"],
  ["basketball", "#5A2D81", "#63727A", "plain", "Sacramento Kings", "Сакраменто Кингз"],
  ["basketball", "#C4CED4", "#000000", "plain", "San Antonio Spurs", "Сан-Антонио Спёрс"],
  ["basketball", "#CE1141", "#000000", "plain", "Toronto Raptors", "Торонто Рэпторс"],
  ["basketball", "#002B5C", "#F9A01B", "plain", "Utah Jazz", "Юта Джаз"],
  ["basketball", "#002B5C", "#E31837", "plain", "Washington Wizards", "Вашингтон Уизардс"],
];

export function normalizeKitName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’ʼ.,]/g, "")
    .replace(/[-\u2010-\u2015]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PREFIXES = ["fc ", "фк ", "fk ", "sk ", "ск ", "hc ", "хк ", "bk ", "бк ", "hockey club ", "football club ", "хоккейный клуб ", "футбольный клуб "];
const SUFFIXES = [" hockey club", " football club", " хоккейный клуб", " футбольный клуб"];

export function kitNameVariants(name: string): string[] {
  const n = normalizeKitName(name);
  const out = new Set<string>([n]);
  for (const p of PREFIXES) if (n.startsWith(p)) out.add(n.slice(p.length));
  for (const s of SUFFIXES) if (n.endsWith(s)) out.add(n.slice(0, -s.length));
  return [...out];
}

const BY_KEY = new Map<string, TeamColors>();
for (const [cat, primary, secondary, pattern, ...aliases] of KIT_ENTRIES) {
  const spec: TeamColors = { primary, secondary, ...(pattern !== "plain" ? { pattern } : {}) };
  for (const alias of aliases) {
    const key = normalizeKitName(alias);
    BY_KEY.set(`${cat}:${key}`, spec);
    if (!BY_KEY.has(key)) BY_KEY.set(key, spec);
  }
}

/** Real club colours/pattern for a team name, or null when not registered. */
export function kitForTeam(name: string | null | undefined, cat?: Cat): TeamColors | null {
  if (!name?.trim()) return null;
  for (const variant of kitNameVariants(name)) {
    if (cat) {
      const hit = BY_KEY.get(`${cat}:${variant}`);
      if (hit) return { ...hit };
    }
    const hit = BY_KEY.get(variant);
    if (hit) return { ...hit };
  }
  return null;
}
