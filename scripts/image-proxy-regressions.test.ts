import assert from "node:assert/strict";
import { GET } from "../src/app/api/img/route";

const originalFetch = globalThis.fetch;
const calls: { url: string; init?: RequestInit }[] = [];
const image = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
const request = (p: string) => new Request(`https://app.test/api/img?p=${encodeURIComponent(p)}`);

const main = async () => {
  try {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("redirect-evil")) return new Response(null, { status: 302, headers: { location: "https://evil.example/x.png" } });
      if (url.includes("redirect-safe")) {
        if (url.endsWith("safe-final.png")) return image();
        return new Response(null, { status: 302, headers: { location: "/res/image/data/safe-final.png" } });
      }
      return image();
    };

    for (const p of [
      "https://liquipedia.net/commons/images/8/8a/Absolute.png",
      "//liquipedia.net/commons/images/8/8a/Protocol.png",
      "/commons/images/8/8a/Legacy.png",
    ]) {
      const response = await GET(request(p));
      assert.equal(response.status, 200, p);
      assert.equal(response.headers.get("content-type"), "image/png");
    }

    const beforeEvil = calls.length;
    assert.equal((await GET(request("https://evil.example/x.png"))).status, 400);
    assert.equal(calls.length, beforeEvil, "evil host must not be fetched");

    const redirect = await GET(request("https://static.flashscore.com/res/image/data/redirect-evil.png"));
    assert.equal(redirect.status, 404, "cross-host redirect must be rejected");
    assert.equal(calls.filter((call) => call.url.includes("evil.example")).length, 0);
    assert.equal(calls.at(-1)?.init?.redirect, "manual");

    const safe = await GET(request("https://static.flashscore.com/res/image/data/redirect-safe.png"));
    assert.equal(safe.status, 200, "same-host HTTPS redirect remains usable");
    assert.equal(calls.filter((call) => call.url.includes("safe-final.png")).length, 1);

    console.log("image proxy regressions: ok");
  } finally {
    globalThis.fetch = originalFetch;
  }
};

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
