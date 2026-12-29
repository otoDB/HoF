import { parse } from "csv-parse/sync";
import ky from "ky";
import pMap from "p-map";
import * as v from "valibot";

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

async function resolveJob(job: Entry): Promise<Resolved> {
  const { year, count, url } = job;
  // シート上でタイトルが空の行は、解決できなければ URL を表示する
  const title = job.title || (url ?? "");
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

type Source = {
  name: string;
  year: string;
  spreadsheetId: string;
  gid: string;
};

// 投票結果のスプレッドシートから src/data/{name}/{year}.json を生成する
export default async function generateFromSpreadsheet({
  name,
  year,
  spreadsheetId,
  gid,
}: Source) {
  const sourceUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}`;
  const csvPath = new URL(`./src/data/${name}/${year}.csv`, import.meta.url);
  const outputPath = new URL(
    `./src/data/${name}/${year}.json`,
    import.meta.url,
  );

  // スプレッドシートを CSV としてエクスポートし、ローカルにも残しておく
  const csv = await ky.get(sourceUrl, { timeout: 60000 }).text();
  await Bun.write(csvPath, csv);

  const rows: string[][] = parse(csv, { relax_column_count: true });

  // 1行目はスプレッドシートのタイトル行なので、ヘッダ行を内容から探す
  const headerIndex = rows.findIndex((r) => r.includes("動画タイトル"));
  const header = rows[headerIndex];
  if (!header) {
    throw new Error(`header row not found: ${name}/${year}.csv`);
  }

  const iCount = header.indexOf("票数");
  const iTitle = header.indexOf("動画タイトル");
  const iUrl = header.indexOf("動画URL");

  const jobs: Entry[] = rows
    .slice(headerIndex + 1)
    .map((r) => {
      const title = (r[iTitle] ?? "").trim();
      const url = (r[iUrl] ?? "").trim();
      const count = Number.parseInt(
        (r[iCount] ?? "").replace(/[^0-9]/g, ""),
        10,
      );
      if ((!title && !url) || Number.isNaN(count)) return null;
      return { year, count, url: url || null, title } satisfies Entry;
    })
    .filter((e): e is Entry => e !== null)
    .toSorted((a, b) => b.count - a.count);

  console.log(`queueing: ${name}/${year} (${jobs.length} items)`);

  // p-map が同時実行数を絞りつつ、入力順を保った結果配列を返す
  let resolved = await pMap(jobs, resolveJob, { concurrency: 8 });
  // roxy は混み合うと失敗を返すので、取れなかった分だけ少ない同時実行数で取り直す
  for (let i = 0; i < 2; i++) {
    resolved = await pMap(resolved, (r) => (r.thumbnail ? r : resolveJob(r)), {
      concurrency: 2,
    });
  }

  await Bun.write(outputPath, `${JSON.stringify(resolved, null, 2)}\n`);

  console.log(
    `wrote: ${outputPath.pathname} (${resolved.length} items, ${
      resolved.filter((r) => r.thumbnail).length
    } thumbnails)`,
  );
}
