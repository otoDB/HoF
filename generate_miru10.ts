import ky from "ky";
import resolveThumbnails from "./thumbnails";

const SOURCE_URL = "https://otomadb.github.io/miru10-extract/data.json";
const OUTPUT_PATH = new URL("./src/data/miru10.json", import.meta.url);

const data: Record<
  string,
  { count: number; url: string | null; title: string; type: string }[]
> = await ky.get(SOURCE_URL).json();

const thumbnails = await resolveThumbnails(
  Object.values(data).flatMap((entries) => entries.map(({ url }) => url)),
);

const resolved = Object.fromEntries(
  Object.entries(data).map(([year, entries]) => [
    year,
    entries.map((entry) => {
      const hit = entry.url ? thumbnails.get(entry.url) : undefined;
      return { ...entry, thumbnail: hit?.thumbnail ?? null };
    }),
  ]),
);

await Bun.write(OUTPUT_PATH, JSON.stringify(resolved));
