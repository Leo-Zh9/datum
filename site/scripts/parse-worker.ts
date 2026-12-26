import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { buffersOf, patience } from "../src/formats/limits.ts";
import { freshWhenFull, model } from "../src/formats/model.ts";
import type { Parsed } from "../src/approx/diff.ts";

// The new file of a pair, when another worker reads it.
let arrive: (from: { parsed?: Parsed; error?: string }) => void;
const other = new Promise<{ parsed?: Parsed; error?: string }>((resolve) => (arrive = resolve));
async function second(wait: number) {
  const silent = new Promise<{ parsed?: Parsed; error?: string }>((resolve) => setTimeout(resolve, wait, { error: "It did not answer." }));
  const { parsed, error } = await Promise.race([other, silent]);
  if (parsed) return parsed;
  self.postMessage({ alone: true }); // the page stops the other worker, which gives its memory back
  throw new Error("The second reader failed. " + error);
}

self.onmessage = async ({ data }) => {
  if (data.second) return arrive(data.second);
  const { base, head, settings, vendor, kernel, helped, file, unit, limit } = data;
  try {
    const load = freshWhenFull(() => {
      if (!self.occtimportjs) importScripts(vendor + "occt-import-js.js");
      return new Promise((resolve, reject) => {
        // The page has the kernel already, unless its download failed.
        const instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) =>
          void WebAssembly.instantiate(kernel as WebAssembly.Module, imports).then(done, reject);
        self.occtimportjs({ locateFile: (file: string) => vendor + file, ...(kernel && { instantiateWasm }) }).then(resolve, reject);
      });
    });
    // The kernel goes on without the memory that its budget refuses, so the page hears of it at once and ends this worker.
    if (limit)
      load.limit = { bytes: limit.bytes, over: (read) => {
        const said = limit.said[+(read.bytes === (file ?? head).bytes)];
        self.postMessage({ over: said });
        return said;
      } };
    if (file) {
      const parsed = await model(file, unit, load);
      return self.postMessage({ parsed }, buffersOf(parsed));
    }
    const ratio = head.bytes.length / base.bytes.length;
    const result = await compare(base, head, load, settings, (progress) => self.postMessage({ progress }),
      helped ? (spent) => second(patience(spent, ratio)) : undefined);
    outlined(result.scene);
    const buffers = new Set(
      result.scene.meshes.flatMap((m) => [
        m.positions.buffer,
        m.index.buffer,
        ...(m.changedFaces ? [m.changedFaces.buffer] : []),
        ...(m.changedCuts ? [m.changedCuts.buffer] : []),
      ]),
    );
    self.postMessage({ result }, [...buffers]);
  } catch (error) {
    if (error instanceof Error && error.cause) console.warn(error.cause);
    self.postMessage({ error: error instanceof Error ? error.message : "Could not read the files." });
  }
};
