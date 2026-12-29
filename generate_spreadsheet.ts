import { parse } from "csv-parse/sync";
import ky from "ky";
import resolveThumbnails from "./resolve_thumbnails";

type Entry = {
  year: string;
  count: number;
  url: string | null;
  title: string;
};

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

  const thumbnails = await resolveThumbnails(jobs.map(({ url }) => url));
  const resolved = jobs.map((job) => {
    const hit = job.url ? thumbnails.get(job.url) : undefined;
    return {
      ...job,
      // シート上でタイトルが空の行は、解決できなければ URL を表示する
      title: hit?.title ?? (job.title || (job.url ?? "")),
      thumbnail: hit?.thumbnail ?? null,
    };
  });

  await Bun.write(outputPath, `${JSON.stringify(resolved, null, 2)}\n`);

  console.log(
    `wrote: ${outputPath.pathname} (${resolved.length} items, ${
      resolved.filter((r) => r.thumbnail).length
    } thumbnails)`,
  );
}
