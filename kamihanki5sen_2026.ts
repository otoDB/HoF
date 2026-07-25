import { parse } from "csv-parse/sync";
import ky from "ky";
import pMap from "p-map";
import * as v from "valibot";

const YEAR = "2026";
const SPREADSHEET_ID = "1UqRoHHXsz_1-TI8BbZdzERemUwlwSe_GhKBSs-KYe6k";
const SOURCE_URL = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/export?format=csv&gid=0`;
const CSV_PATH = new URL(
  `./src/data/kamihanki5sen/${YEAR}.csv`,
  import.meta.url,
);
const OUTPUT_PATH = new URL(
  `./src/data/kamihanki5sen/${YEAR}.json`,
  import.meta.url,
);

type Entry = {
  year: string;
  count: number;
  url: string | null;
  title: string;
};

type Resolved = Entry & { thumbnail: string | null };

const roxySchema = v.object({
  status: v.literal("ok"),
  payload: v.object({
    title: v.string(),
    url: v.string(),
    thumbnail: v.string(),
  }),
});

// スプレッドシートを CSV としてエクスポートし、ローカルにも残しておく
const csv = await ky.get(SOURCE_URL, { timeout: 60000 }).text();
await Bun.write(CSV_PATH, csv);

const rows: string[][] = parse(csv, { relax_column_count: true });

// 1行目はスプレッドシートのタイトル行なので、ヘッダ行を内容から探す
const headerIndex = rows.findIndex((r) => r.includes("動画タイトル"));
const header = rows[headerIndex];
if (!header) {
  throw new Error(`header row not found: ${YEAR}.csv`);
}

const iCount = header.indexOf("票数");
const iTitle = header.indexOf("動画タイトル");
const iUrl = header.indexOf("動画URL");

const jobs: Entry[] = rows
  .slice(headerIndex + 1)
  .map((r) => {
    const title = (r[iTitle] ?? "").trim();
    const url = (r[iUrl] ?? "").trim();
    const count = Number.parseInt((r[iCount] ?? "").replace(/[^0-9]/g, ""), 10);
    if (!title || Number.isNaN(count)) return null;
    return { year: YEAR, count, url: url || null, title } satisfies Entry;
  })
  .filter((e): e is Entry => e !== null)
  .toSorted((a, b) => b.count - a.count);

console.log(`queueing: ${YEAR} (${jobs.length} items)`);

async function resolveJob(job: Entry): Promise<Resolved> {
  const { year, count, title, url } = job;
  if (!url) {
    return { year, count, title, url, thumbnail: null };
  }

  const roxyUrl = new URL("https://roxy.otodb.net/json");
  roxyUrl.searchParams.set("q", url);

  try {
    const roxyData = v.safeParse(
      roxySchema,
      await ky
        .get(roxyUrl, {
          retry: { limit: 3, methods: ["get"] },
          timeout: 20000,
          throwHttpErrors: false,
        })
        .json(),
    );

    if (!roxyData.success) {
      return { year, count, title, url, thumbnail: null };
    }

    console.log(`resolved: ${url}`);
    return {
      year,
      count,
      url,
      title: roxyData.output.payload.title,
      thumbnail: roxyData.output.payload.thumbnail,
    };
  } catch (e) {
    console.error(e);
    return { year, count, title, url, thumbnail: null };
  }
}

// p-map が同時実行数を絞りつつ、入力順を保った結果配列を返す
const resolved = await pMap(jobs, resolveJob, { concurrency: 24 });

await Bun.write(OUTPUT_PATH, `${JSON.stringify(resolved, null, 2)}\n`);

console.log(
  `wrote: ${OUTPUT_PATH.pathname} (${resolved.length} items, ${
    resolved.filter((r) => r.thumbnail).length
  } thumbnails)`,
);
