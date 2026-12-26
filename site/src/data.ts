// Load public samples or compare local files in a cancellable browser worker.

import type { Parsed } from "./approx/diff.ts";
import { budget, counted, MB } from "./formats/budget.ts";
import { buffersOf, sizeError, timeLimit, together } from "./formats/limits.ts";
import { defaults, type Settings, type Unit } from "./formats/settings.ts";
import { unpack } from "./lib/packed.ts";
import { asset, VENDOR } from "./lib/paths.ts";
import type { Report, Scene, Side } from "./types.ts";

async function get(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  return r;
}

export async function loadSample(name: string): Promise<{ scene: Scene; report: Report }> {
  const dir = asset(`/samples/${name}/`);
  const [sceneJson, reportJson, bin] = await Promise.all([
    get(dir + "scene.json").then((r) => r.json()),
    get(dir + "report.json").then((r) => r.json()),
    get(dir + "geometry.bin").then((r) => r.arrayBuffer()),
  ]);
  const scene: Scene = {
    pairs: sceneJson.pairs,
    registration: sceneJson.registration,
    meshes: unpack(sceneJson.meshes, bin),
    base: sceneJson.base,
    head: sceneJson.head,
  };
  return { scene, report: { mode: "exact", ...reportJson } };
}

const asked = new Map<string, Promise<unknown>>();
let kernel: Promise<WebAssembly.Module | undefined> | undefined;
const needsKernel = (names: string[]) => names.some((name) => /\.(ste?p|ige?s|brep)$/i.test(name));
// Get the code of the reader before it is needed: its worker, and the CAD kernel (3 MB) for files that need it.
// A download that fails counts as finished. The comparison asks again and says so.
export function prepareReader(names: string[]) {
  const files = ["parse-worker.js"];
  if (needsKernel(names)) {
    files.push("occt-import-js.js");
    // Kept here, because a private window does not keep so large a file in its cache.
    // Some browsers have no WebAssembly, or none that compiles a download. The comparison says so.
    kernel ??= (async () => WebAssembly.compileStreaming(fetch(VENDOR + "occt-import-js.wasm")))().catch((error) => void console.warn(error));
  }
  for (const file of files)
    if (!asked.has(file)) asked.set(file, fetch(VENDOR + file).then((r) => r.arrayBuffer()).then(() => {}).catch(console.warn));
  return Promise.all([...files.map((file) => asked.get(file)), kernel]);
}

export async function readPair(base: File, head: File, signal: AbortSignal) {
  const error = sizeError(base) || sizeError(head);
  if (error) throw new Error(error);
  const read = async (file: File) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const pair = await Promise.all([read(base), read(head)]);
  signal.throwIfAborted();
  return pair;
}

export async function compareFiles(
  [base, head]: Awaited<ReturnType<typeof readPair>>,
  progress: (message: string) => void,
  settings: Settings = defaults,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { hardwareConcurrency: cores, deviceMemory: memory, maxTouchPoints: touches, vendor: maker } = navigator as Navigator & { deviceMemory?: number };
  const plan = budget(counted(base), counted(head), { memory, touches, touch: matchMedia("(pointer: coarse)").matches, apple: /Apple/.test(maker) });
  if (plan?.refuse !== undefined) throw new Error(plan.refuse);
  // What each reader may take, and what is said when a file asks for more.
  const limit = plan && { bytes: plan.kernel * MB, said: [plan.stopped("old"), plan.stopped("new")] };
  return new Promise<{ report: Report; scene: Scene; fits?: { side: Side; unit: Unit }; timing: { readMs: number; diffMs: number } }>(
    (resolve, reject) => {
      const vendor = new URL(VENDOR, location.href).href, cad = needsKernel([base.name]) && needsKernel([head.name]);
      const both = cad && together(base.bytes.length + head.bytes.length, cores, !!plan?.both);
      const worker = new Worker(VENDOR + "parse-worker.js");
      // The helper reads the new file while the worker reads the old one. It starts here and not in the worker,
      // because a worker that is busy cannot start another.
      const helper = both ? new Worker(VENDOR + "parse-worker.js") : undefined;
      // The kernel never ends on some damaged BREP files.
      let reading = [base, head].every(({ name }) => /\.brep$/i.test(name));
      const timer = setTimeout(
        () => done(reading ? "The BREP files could not be read in time. One of them may be damaged. Export it again." : "Comparison timed out. Try a smaller model."),
        timeLimit(base.bytes.length + head.bytes.length, needsKernel([base.name, head.name])),
      );
      const cancel = () => done("Comparison cancelled.");
      signal?.addEventListener("abort", cancel, { once: true });
      function done(error?: string) {
        signal?.removeEventListener("abort", cancel);
        clearTimeout(timer);
        worker.terminate();
        helper?.terminate();
        if (error) reject(new Error(error));
      }
      worker.onmessage = ({ data }) => {
        if (data.progress) {
          reading &&= data.progress.startsWith("Reading");
          return progress(data.progress);
        }
        if (data.over) return done(data.over); // the kernel would go on without the memory, so it ends here
        if (data.alone) return helper?.terminate();
        if (!data.result) return done(data.error || "Could not read the model.");
        done();
        resolve(data.result);
      };
      worker.onerror = (e) => done(e.message || "Could not start the reader.");
      const pass = (second: { parsed?: Parsed; error?: string }) => {
        helper!.terminate(); // gives its memory back
        worker.postMessage({ second }, second.parsed ? buffersOf(second.parsed) : []);
      };
      if (helper) {
        helper.onmessage = ({ data }) => (data.over ? done(data.over) : pass(data));
        helper.onerror = ({ message }) => pass({ error: message });
      }
      const send = (kernel?: WebAssembly.Module) => {
        helper?.postMessage({ file: head, unit: settings.head, vendor, kernel, limit });
        worker.postMessage({ base, head, settings, vendor, kernel, helped: both, limit }, [base.bytes.buffer, head.bytes.buffer]);
      };
      // Without the kernel the worker gets its own.
      Promise.resolve(needsKernel([base.name, head.name]) ? kernel : undefined).then(send).catch((error) => {
        console.warn(error);
        send();
      }).catch((error) => done((error as Error).message));
    },
  );
}
