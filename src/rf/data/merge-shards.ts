// Merges src/rf/data/shards/*.json into the main data files, then deletes each merged shard.
// Usage: node src/rf/data/merge-shards.ts
import { readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";

const dir = new URL("./", import.meta.url);
const read = (f: string) => JSON.parse(readFileSync(new URL(f, dir), "utf8"));
const write = (f: string, v: unknown) => writeFileSync(new URL(f, dir), JSON.stringify(v, null, 2) + "\n");
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

const main = {
  substances: read("substances.json"),
  aliases: read("aliases.json"),
  citations: read("citations.json"),
  effects: read("effects.json"),
};

for (const file of readdirSync(new URL("shards/", dir)).filter((f) => f.endsWith(".json"))) {
  const shard = read(`shards/${file}`);
  const urlToId = new Map<string, string>(main.citations.map((c: any) => [c.url, c.id]));
  const rename = new Map<string, string>();
  for (const c of shard.citations ?? []) {
    const existing = urlToId.get(c.url);
    if (existing) { rename.set(c.id, existing); continue; }
    let id = c.id;
    while (main.citations.some((x: any) => x.id === id)) id += "-2";
    rename.set(c.id, id);
    main.citations.push({ ...c, id });
    urlToId.set(c.url, id);
  }
  const subIds = new Set(main.substances.map((s: any) => s.id));
  for (const s of shard.substances ?? []) if (!subIds.has(s.id)) main.substances.push(s);
  const aliasKeys = new Set(main.aliases.map((a: any) => `${a.text.toLowerCase()}|${a.substanceId}`));
  for (const a of shard.aliases ?? []) if (!aliasKeys.has(`${a.text.toLowerCase()}|${a.substanceId}`)) main.aliases.push(a);
  const effIds = new Set(main.effects.map((e: any) => e.id));
  for (const e of shard.effects ?? []) {
    if (effIds.has(e.id)) continue;
    main.effects.push({ ...e, citationIds: e.citationIds.map((c: string) => rename.get(c) ?? c) });
  }
  rmSync(new URL(`shards/${file}`, dir));
  console.log(`merged ${file}`);
}

main.substances.sort(byId);
main.citations.sort(byId);
main.effects.sort(byId);
main.aliases.sort((a: any, b: any) => a.text.localeCompare(b.text) || a.substanceId.localeCompare(b.substanceId));
for (const [k, v] of Object.entries(main)) write(`${k}.json`, v);
