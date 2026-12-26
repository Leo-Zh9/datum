// Puts the results of run.mjs into one table, with a column for each run:
//   node scripts/scorecard/table.mjs [--files] [--made FOLDER] WHERE FOLDER [WHERE FOLDER ...]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { table, twice } from "./judge.mjs";
import { formatTable } from "./coverage.mjs";

const { values: { files, made }, positionals } = parseArgs({
  allowPositionals: true, options: { files: { type: "boolean" }, made: { type: "string" } },
});
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const here = (name) => read(new URL(name, import.meta.url));
const pairs = [
  ...(files || made ? [] : here("pairs.json")), ...(files ? twice(here("files.json")) : []),
  ...(made ? read(join(made, "pairs.json")) : []),
];
const runs = [];
for (let i = 0; i < positionals.length; i += 2) {
  const [where, folder] = positionals.slice(i, i + 2);
  const files = pairs.map(({ id }) => join(folder, id + ".json")).filter((file) => existsSync(file));
  const seen = files.map((file) => JSON.parse(readFileSync(file, "utf8")));
  runs.push({ where, results: new Map(seen.map((one) => [one.id, one])) });
}
if (!runs.length) throw new Error("Name each run and the folder of its results.");
process.stdout.write(formatTable(pairs, runs) + "\n");
for (const group of new Set(pairs.map((pair) => pair.group))) {
  process.stdout.write(table(pairs.filter((pair) => pair.group === group), runs, group) + "\n");
}
