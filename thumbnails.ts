import * as v from "valibot";

// 動画の URL からサムネイルと題名を引く。
// otoDB に登録済みのものは、otoDB が日次で書き出す索引から引き、
// それ以外のニコニコ動画はニコニコの検索 API でまとめて引く

const {
  // 手元で試すときは file:// の URL も指定できる
  OTODB_SNAPSHOT_URL = "https://otodb.net/snapshot.json",
} = process.env;
const NICONICO_API_URL =
  "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search";
// ニコニコの検索 API が 1 回で返せる件数の上限
const NICONICO_BATCH_SIZE = 100;
const USER_AGENT = "otodb-hof";

export type Thumbnail = { title?: string; thumbnail?: string };

const snapshotSchema = v.object({
  version: v.literal(1),
  sources: v.record(
    v.string(),
    v.object({ title: v.string(), thumbnail: v.optional(v.string()) }),
  ),
});

const niconicoSchema = v.object({
  data: v.array(
    v.object({
      contentId: v.string(),
      title: v.string(),
      thumbnailUrl: v.nullable(v.string()),
    }),
  ),
});

// 取得に失敗したまま続けるとサムネイルの欠けたサイトが公開されるので、例外にする
async function fetchJson(url: URL): Promise<unknown> {
  let error: unknown;
  for (const wait of [0, 2000, 10000]) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(60000),
      });
      // file:// の応答は status が 0 や 200 になる
      if (url.protocol !== "file:" && !res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } catch (e) {
      error = e;
    }
  }
  throw new Error(`cannot fetch ${url}`, { cause: error });
}

let snapshot: ReturnType<typeof fetchSnapshot> | undefined;

async function fetchSnapshot() {
  const { sources } = v.parse(
    snapshotSchema,
    await fetchJson(new URL(OTODB_SNAPSHOT_URL)),
  );
  console.log(`snapshot: ${Object.keys(sources).length} sources`);
  return sources;
}

// URL に対応する索引のキー (`{platform}:{source_id}`) を、優先順に返す
export function sourceKeys(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }

  const host = parsed.hostname.replace(/^(www|m)\./, "");
  const [first, second, third] = parsed.pathname.split("/").filter(Boolean);

  switch (host) {
    case "nicovideo.jp":
      return (first === "watch" || first === "shorts") && second
        ? [`niconico:${second}`]
        : [];
    case "nico.ms":
      return first ? [`niconico:${first}`] : [];
    case "youtube.com": {
      const id =
        first === "watch"
          ? parsed.searchParams.get("v")
          : first === "shorts" || first === "live"
            ? second
            : null;
      return id ? [`youtube:${id}`] : [];
    }
    case "youtu.be":
      return first ? [`youtube:${first}`] : [];
    case "bilibili.com": {
      if (first !== "video" || !second) return [];
      // 分割投稿の ID は `BV…_p2` の形
      const page = parsed.searchParams.get("p") ?? "1";
      const paged = `bilibili:${second}_p${page}`;
      const base = `bilibili:${second}`;
      return page === "1" ? [base, paged] : [paged, base];
    }
    case "twitter.com":
    case "x.com":
      return second === "status" && third ? [`twitter:${third}`] : [];
    case "acfun.cn":
      return first === "v" && second ? [`acfun:${second}`] : [];
    case "otomad.site":
      return first === "notes" && second ? [`otomad.site:${second}`] : [];
    // SoundCloud の source_id は URL から分からない
    default:
      return [];
  }
}

async function fetchNiconico(ids: string[]) {
  const found = new Map<string, Thumbnail>();
  for (let i = 0; i < ids.length; i += NICONICO_BATCH_SIZE) {
    const url = new URL(NICONICO_API_URL);
    url.searchParams.set("q", "");
    url.searchParams.set("targets", "title");
    url.searchParams.set("fields", "contentId,title,thumbnailUrl");
    url.searchParams.set("_sort", "-viewCounter");
    url.searchParams.set("_limit", String(NICONICO_BATCH_SIZE));
    url.searchParams.set("_context", USER_AGENT);
    ids.slice(i, i + NICONICO_BATCH_SIZE).forEach((id, j) => {
      url.searchParams.set(`filters[contentId][${j}]`, id);
    });

    const { data } = v.parse(niconicoSchema, await fetchJson(url));
    for (const { contentId, title, thumbnailUrl } of data) {
      found.set(contentId, {
        title,
        ...(thumbnailUrl && { thumbnail: thumbnailUrl }),
      });
    }
  }
  return found;
}

// URL ごとの題名とサムネイルを返す。分からなかった URL は含まれない
export default async function resolveThumbnails(
  urls: (string | null)[],
): Promise<Map<string, Thumbnail>> {
  snapshot ??= fetchSnapshot();
  const sources = await snapshot;

  const resolved = new Map<string, Thumbnail>();
  // 索引にサムネイルが無いニコニコ動画
  const missing = new Map<string, string[]>();
  for (const url of new Set(urls)) {
    if (url === null) continue;
    const keys = sourceKeys(url);
    const hit = keys.map((k) => sources[k]).find((s) => s !== undefined);
    if (hit) {
      resolved.set(url, {
        title: hit.title,
        ...(hit.thumbnail && { thumbnail: hit.thumbnail }),
      });
    }
    if (hit?.thumbnail) continue;

    const id = keys[0]?.match(/^niconico:((sm|so|nm|ss)\d+)$/)?.[1];
    if (id) missing.set(id, [...(missing.get(id) ?? []), url]);
  }

  const niconico = await fetchNiconico([...missing.keys()]);
  for (const [id, sameVideo] of missing) {
    const found = niconico.get(id);
    if (!found) continue;
    for (const url of sameVideo) {
      resolved.set(url, { ...found, ...resolved.get(url) });
    }
  }

  const count = [...resolved.values()].filter((r) => r.thumbnail).length;
  console.log(
    `thumbnails: ${count}/${new Set(urls.filter(Boolean)).size} urls (${niconico.size}/${missing.size} from niconico)`,
  );
  return resolved;
}
