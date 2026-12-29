import ky from "ky";
import resolveThumbnails from "./thumbnails";

const SOURCE_URL = "https://otodb.github.io/10sen-extract/data.json";
const OUTPUT_PATH = new URL("./src/data/10sen.json", import.meta.url);

const data10sen: Record<
  string,
  { count: number; url: string | null; title: string; type: string }[]
> = await ky.get(SOURCE_URL).json();

const jobs = Object.entries(data10sen).flatMap(([y, d]) => {
  console.log(`queueing: ${y} (${d.length} items)`);
  return d.map(({ count, title, url }) => ({ year: y, count, title, url }));
});

const thumbnails = await resolveThumbnails(jobs.map(({ url }) => url));
const resolved = jobs.map(({ year, count, title, url }) => {
  const hit = url ? thumbnails.get(url) : undefined;
  return {
    year,
    count,
    url,
    // 選出当時の題名を使い、無いときだけ今の題名で補う
    title: title || hit?.title || (url ?? ""),
    thumbnail: hit?.thumbnail ?? null,
  };
});

await Bun.write(
  OUTPUT_PATH,
  JSON.stringify(Object.groupBy(resolved, (r) => r.year)),
);
