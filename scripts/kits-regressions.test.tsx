import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { JerseyBadge } from "../src/components/ui";
import { kitForTeam } from "../src/lib/kits";
import { resolveTeamColors } from "../src/lib/leagues";
import type { EvFull } from "../src/lib/types";

// Real club colours/patterns, matched by English and Russian spellings alike.
const arsenal = kitForTeam("Arsenal", "football");
assert.ok(arsenal, "Arsenal must be registered");
assert.equal(arsenal!.primary, "#EF0107");
assert.equal(arsenal!.pattern, "sleeves", "Arsenal home kit: red body, white sleeves");
assert.deepEqual(kitForTeam("Арсенал", "football"), arsenal, "the Russian spelling (Flashscore) must resolve to the same kit");

const palace = kitForTeam("Кристал Пэлас", "football");
assert.ok(palace, "Crystal Palace must be registered under its Russian name");
assert.equal(palace!.primary, "#1B458F");
assert.equal(palace!.secondary, "#C4122E");
assert.equal(palace!.pattern, "stripes", "Crystal Palace home kit is blue/red stripes — not a hash colour");

assert.equal(kitForTeam("ФК Барселона", "football")?.pattern, "stripes", "a leading ФК prefix must not break matching");
assert.equal(kitForTeam("Paris Saint-Germain", "football")?.pattern, "band", "PSG home kit carries the chest band");
assert.equal(kitForTeam("ПСЖ", "football")?.pattern, "band");
assert.equal(kitForTeam("Ювентус", "football")?.pattern, "stripes");

const dinamo = kitForTeam("Динамо Минск", "hockey");
assert.ok(dinamo, "KHL Dinamo Minsk must be registered");
assert.equal(dinamo!.primary, "#00539F", "Dinamo Minsk wears blue — the old hash palette showed orange");
assert.ok(kitForTeam("Лада", "hockey"), "KHL Lada must be registered");

assert.equal(kitForTeam("Toronto Maple Leafs", "hockey")?.primary, "#003E7E");
const lakers = kitForTeam("Лос-Анджелес Лейкерс", "basketball");
assert.ok(lakers, "NBA Lakers must be registered under the Russian name");
assert.equal(lakers!.primary, "#552583");
assert.equal(lakers!.secondary, "#FDB927");

// A shared city name without a licence suffix must not guess the wrong league's kit.
assert.equal(kitForTeam("Лос-Анджелес", "hockey"), null);
assert.equal(kitForTeam("Лос-Анджелес", "basketball"), null);
assert.equal(kitForTeam("Команда Известная Только Ей", "football"), null, "unknown teams keep the existing fallback colours");

// Registry wins inside resolveTeamColors without touching ESPN.
const ev = {
  home: "Arsenal",
  away: "Кристал Пэлас",
  cat: "football",
  ref: { url: "https://www.flashscore.com/football/england/premier-league/", hs: "", as: "" },
} as unknown as EvFull;
async function checkResolve() {
  const resolved = await resolveTeamColors(ev);
  assert.equal(resolved.home.pattern, "sleeves");
  assert.equal(resolved.away.pattern, "stripes");
  assert.equal(resolved.away.primary, "#1B458F");
}
void checkResolve();

// The badge actually paints the pattern: striped kit contains repeated secondary bands.
const striped = renderToStaticMarkup(
  <JerseyBadge cat="football" colors={{ primary: "#1B458F", secondary: "#C4122E", pattern: "stripes" }} abbr="CRY" size={40} />,
);
assert.ok((striped.match(/#C4122E/g) ?? []).length >= 4, "striped kit must paint several secondary stripes");
assert.ok(striped.includes("clipPath") || striped.includes("clip-path"), "the pattern must be clipped to the shirt silhouette");

const hoopsShirt = renderToStaticMarkup(
  <JerseyBadge cat="hockey" colors={{ primary: "#003E7E", secondary: "#FFFFFF" }} abbr="TOR" size={40} />,
);
assert.ok(hoopsShirt.includes("#003E7E"), "hockey sweater must use the club primary colour");

// Basketball jersey: side panels in the secondary colour inside the vest silhouette.
const vest = renderToStaticMarkup(
  <JerseyBadge cat="basketball" colors={{ primary: "#552583", secondary: "#FDB927" }} abbr="LAL" size={40} />,
);
assert.ok((vest.match(/#FDB927/g) ?? []).length >= 3, "basketball jersey must show secondary trim/panels");

console.log("kits regressions: ok");
