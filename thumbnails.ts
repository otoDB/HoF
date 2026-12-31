import * as v from "valibot";

// 動画の URL からサムネイルと題名を引く。
// otoDB に登録済みのものは、otoDB の DB を公開している SQLBin から引き、
// それ以外のニコニコ動画はニコニコの検索 API でまとめて引く

const SQLBIN_URL = "https://sqlbin.otodb.net/";
const NICONICO_API_URL =
  "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search";
// ニコニコの検索 API が 1 回で返せる件数の上限
const NICONICO_BATCH_SIZE = 100;
const USER_AGENT = "otodb-hof";

export type Thumbnail = { title?: string; thumbnail?: string };

// 投稿 (`{platform}:{source_id}`) ごとの題名とサムネイル。
// サムネイルの選び方は otoDB の作品のもの (MediaWork.thumbnail) に合わせる。
// SQLBin の書き出しは行数の上限で黙って打ち切られるので、1 行にまとめて返させる
const SOURCES_SQL = `
WITH source AS (
  SELECT
    id, media_id, platform, source_id, url, title,
    coalesce(
      'https://cdn.otodb.net/t/' || substr(thumbnail_hash, 1, 2) || '/' ||
        substr(thumbnail_hash, 3, 2) || '/' || thumbnail_hash || '.' ||
        CASE thumbnail_mime WHEN 1 THEN 'jpg' WHEN 2 THEN 'png' WHEN 3 THEN 'webp' END,
      nullif(thumbnail_url, '')
    ) AS thumbnail
  FROM otodb_worksource
),
first_source AS (
  SELECT DISTINCT ON (media_id) media_id, thumbnail
  FROM source
  WHERE media_id IS NOT NULL AND thumbnail IS NOT NULL
  ORDER BY media_id, id
)
SELECT json_object_agg(
  CASE s.platform
    WHEN 1 THEN 'youtube'
    WHEN 2 THEN 'niconico'
    WHEN 3 THEN 'bilibili'
    WHEN 4 THEN 'soundcloud'
    WHEN 5 THEN 'twitter'
    WHEN 6 THEN 'acfun'
    WHEN 7 THEN 'otomad.site'
    ELSE s.platform::text
  END || ':' ||
  -- SoundCloud の source_id は URL から分からないので、URL のパスで引けるようにする
  CASE s.platform
    WHEN 4 THEN rtrim(regexp_replace(s.url, '^https?://[^/]+/', ''), '/')
    ELSE s.source_id
  END,
  json_strip_nulls(json_build_object(
    'title', coalesce(w.title, s.title, ''),
    'thumbnail', coalesce(t.thumbnail, f.thumbnail, nullif(w._thumbnail, ''), s.thumbnail)
  ))
) AS sources
FROM source s
LEFT JOIN otodb_mediawork m ON m.id = s.media_id
-- 統合された作品は、統合先のものを使う
LEFT JOIN otodb_mediawork w ON w.id = coalesce(m.moved_to_id, m.id)
LEFT JOIN source t ON t.id = w.thumbnail_source_id
LEFT JOIN first_source f ON f.media_id = w.id
`;

const sourcesSchema = v.tuple([
  v.object({
    sources: v.record(
      v.string(),
      v.object({ title: v.string(), thumbnail: v.optional(v.string()) }),
    ),
  }),
]);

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
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } catch (e) {
      error = e;
    }
  }
  throw new Error(`cannot fetch ${url.origin}${url.pathname}`, {
    cause: error,
  });
}

let otodb: ReturnType<typeof fetchOtodb> | undefined;

async function fetchOtodb() {
  const url = new URL(SQLBIN_URL);
  url.searchParams.set("sql", SOURCES_SQL);
  url.searchParams.set("export", "json");

  const [{ sources }] = v.parse(sourcesSchema, await fetchJson(url));
  console.log(`otodb: ${Object.keys(sources).length} sources`);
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
    case "soundcloud.com":
      return first && second
        ? [`soundcloud:${[first, second, third].filter(Boolean).join("/")}`]
        : [];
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
  otodb ??= fetchOtodb();
  const sources = await otodb;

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
