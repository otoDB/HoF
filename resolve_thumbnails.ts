import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import pMap from "p-map";
import * as v from "valibot";

// roxy への問い合わせ結果のキャッシュ。public/ に置いてサイトと一緒にデプロイし、
// 次のビルドはデプロイ先から引き継ぐ
const CACHE_PATH = new URL("./public/roxy.json", import.meta.url);
const {
  // 空文字にすると引き継がない
  ROXY_CACHE_URL = "https://hof.otodb.net/roxy.json",
  ROXY_CONCURRENCY = "2",
  ROXY_RETRY_MISSING,
} = process.env;
const CONCURRENCY = Number(ROXY_CONCURRENCY);
// 1 にすると、過去に「見つからない」と返された URL も問い合わせ直す
const RETRY_MISSING = ROXY_RETRY_MISSING === "1";
// これだけ連続で応答が無ければ roxy に繋がらないとみなし、残りは問い合わせない
const MAX_CONSECUTIVE_FAILURES = 20;

export type Resolved = { title: string; thumbnail: string };
// null は roxy が「見つからない」と答えたもの
type Cache = Record<string, Resolved | null>;

const foundSchema = v.object({
  status: v.literal("ok"),
  payload: v.object({ title: v.string(), thumbnail: v.string() }),
});
const badSchema = v.object({ status: v.literal("bad") });

type Result =
  | { type: "found"; value: Resolved }
  | { type: "missing" }
  // reachable: roxy 自体は応答していて、その URL だけが失敗している
  | { type: "failed"; reason: string; reachable: boolean };

async function request(url: string): Promise<Result> {
  const roxyUrl = new URL("https://roxy.otodb.net/json");
  roxyUrl.searchParams.set("q", url);

  try {
    const res = await fetch(roxyUrl, { signal: AbortSignal.timeout(20000) });
    const body: unknown = await res.json().catch(() => null);

    const found = v.safeParse(foundSchema, body);
    if (found.success) {
      return { type: "found", value: found.output.payload };
    }
    const bad = v.is(badSchema, body);
    if (bad && (res.status === 400 || res.status === 404)) {
      return { type: "missing" };
    }
    return {
      type: "failed",
      reason: `HTTP ${res.status} ${res.headers.get("content-type")}`,
      reachable: bad,
    };
  } catch (e) {
    return { type: "failed", reason: String(e), reachable: false };
  }
}

async function requestWithRetry(url: string): Promise<Result> {
  let result = await request(url);
  for (const wait of [1000, 5000]) {
    if (result.type !== "failed") break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    result = await request(url);
  }
  return result;
}

async function readLocalCache(): Promise<Cache> {
  try {
    return JSON.parse(await readFile(CACHE_PATH, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

// 取得に失敗したまま続けると、空に近いキャッシュで上書きしてデプロイしてしまう。
// まだデプロイされていない (404) 場合を除き、ビルドを失敗させる
async function fetchDeployedCache(): Promise<Cache> {
  if (!ROXY_CACHE_URL) return {};
  const res = await fetch(ROXY_CACHE_URL, {
    signal: AbortSignal.timeout(60000),
  });
  if (res.status === 404) return {};
  if (!res.ok) {
    throw new Error(`cannot fetch ${ROXY_CACHE_URL}: HTTP ${res.status}`);
  }
  return (await res.json()) as Cache;
}

async function readCache(): Promise<Cache> {
  const cache = await fetchDeployedCache();
  for (const [url, value] of Object.entries(await readLocalCache())) {
    // 手元の「見つからない」で、解決済みのものを消さない
    if (value !== null || cache[url] === undefined) cache[url] = value;
  }
  return cache;
}

async function writeCache(cache: Cache) {
  // 差分が読めるように、キー順で1件1行にする
  const lines = Object.keys(cache)
    .toSorted()
    .map((k) => `${JSON.stringify(k)}: ${JSON.stringify(cache[k])}`);
  const tmpPath = new URL(`${CACHE_PATH.href}.tmp`);
  await mkdir(new URL(".", CACHE_PATH), { recursive: true });
  await writeFile(tmpPath, `{\n${lines.join(",\n")}\n}\n`);
  await rename(tmpPath, CACHE_PATH);
}

// URL ごとのタイトルとサムネイルを返す。解決できなかった URL は含まれない
export default async function resolveThumbnails(
  urls: (string | null)[],
): Promise<Map<string, Resolved>> {
  const cache = await readCache();
  const unique = [...new Set(urls.filter((u): u is string => u !== null))];
  const targets = unique.filter(
    (u) => cache[u] === undefined || (RETRY_MISSING && cache[u] === null),
  );
  console.log(
    `thumbnails: ${unique.length} urls, ${targets.length} to request`,
  );

  let done = 0;
  let skipped = 0;
  let consecutiveFailures = 0;
  const failures = new Map<string, number>();

  await pMap(
    targets,
    async (url) => {
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        skipped++;
        return;
      }
      const result = await requestWithRetry(url);
      if (result.type === "failed") {
        consecutiveFailures = result.reachable ? 0 : consecutiveFailures + 1;
        failures.set(result.reason, (failures.get(result.reason) ?? 0) + 1);
        return;
      }
      consecutiveFailures = 0;
      cache[url] = result.type === "found" ? result.value : null;
      if (++done % 200 === 0) {
        await writeCache(cache);
        console.log(`thumbnails: ${done}/${targets.length}`);
      }
    },
    { concurrency: CONCURRENCY },
  );

  // 新しく解決したものが無くても、デプロイするために書き出す
  await writeCache(cache);

  // 失敗してもビルドは通すので、原因はここに残す
  for (const [reason, count] of failures) {
    console.warn(`thumbnails: failed ${count} urls: ${reason}`);
  }
  if (skipped > 0) {
    console.warn(
      `thumbnails: gave up after ${MAX_CONSECUTIVE_FAILURES} consecutive failures, skipped ${skipped} urls`,
    );
  }

  const resolved = new Map<string, Resolved>();
  for (const url of unique) {
    const hit = cache[url];
    if (hit) resolved.set(url, hit);
  }
  return resolved;
}
