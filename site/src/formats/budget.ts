// The memory that one comparison may take. It is the smallest of three numbers: what the two files should need, a share
// of the device's memory where the browser reports it, and a maximum that is lower on phones and tablets. Only the CAD
// kernel is held to it for now: it is the part that can take 2 GB for a file of 2 KB. All sizes are in MB.
import { ext } from "./settings.ts";

export const MB = 2 ** 20;
// What the kernel should need for one STEP file. Its faces decide, not its size: about 110 KB each. In 156 real files
// from 6 KB to 70 MB the kernel took 0.63 to 1.04 of this. It grows by a fifth at a time, so nothing can be closer.
const START = 30, FOR_FACE = 0.1, FOR_RECORD = 0.0004;
// IGES and BREP have only their size. In the 57 files that were measured, all under 5 MB, a MB took up to about this
// much. The low end is a guess, so that such a pair is seldom refused.
const FOR_MB: Record<string, number> = { igs: 30, iges: 30, brep: 120 }, LEAST_FOR_MB = 4;
// What a comparison takes from the device: the page with the kernel's code and what it keeps, then for each MB of the
// kernel, then for each MB of both files. Apple's engine, which is the only one on its phones and tablets, takes far
// more. Its Linux build took 0.75 to 1.07 of these numbers for eleven STEP pairs, ten of them real. No phone was measured.
const USUAL = [300, 1, 6], APPLE = [360, 4, 14];
// A file may take this many times what it should need. Above 100 MB no STEP file needed less than 0.77 of it, and what
// needs more than a device has at this low end is not started.
const ROOM = 1.5, LOW = 0.75;
// Half of the memory that the browser reports, which is in GB, rounded and seldom above 8. And the least that it gives.
const SHARE = 500, LEAST = 450;
// The most on a computer, and on a phone or tablet, where the system closes a page that takes too much. The second is
// a careful guess.
const COMPUTER = 3500, PHONE = 800;
// The kernel cannot use more, whatever the device has.
const READER = 2048;

export type Device = { memory?: number; touch: boolean; touches: number; apple: boolean };
// `kernel` is what the kernel should need for the file, and `low` the least that it could need.
export type Counted = { type: string; mb: number; kernel: number; low: number; faces?: number };
type Side = "old" | "new";

const space = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13);
const FACES = ["ADVANCED_FACE", "FACE_SURFACE"].map((word) => [...word].map((letter) => letter.charCodeAt(0)));
// The records of a STEP file and its faces, counted in the text: "#12 = ADVANCED_FACE(".
export function stepCounts(bytes: Uint8Array) {
  let records = 0, faces = 0;
  for (let at = bytes.indexOf(61); at >= 0; at = bytes.indexOf(61, at + 1)) {
    let i = at - 1;
    while (space(bytes[i])) i--;
    const digits = i;
    while (bytes[i] >= 48 && bytes[i] <= 57) i--;
    if (i === digits || bytes[i] !== 35) continue;
    records++;
    let start = at + 1;
    while (space(bytes[start])) start++;
    if (FACES.some((word) => word.every((letter, k) => bytes[start + k] === letter))) faces++;
  }
  return { records, faces };
}

export function counted({ name, bytes }: { name: string; bytes: Uint8Array }): Counted {
  const type = ext(name), mb = bytes.length / MB;
  if (/^ste?p$/.test(type)) {
    const { records, faces } = stepCounts(bytes), kernel = START + FOR_FACE * faces + FOR_RECORD * records;
    return { type, mb, faces, kernel, low: Math.max(START, LOW * kernel) };
  }
  if (!(type in FOR_MB)) return { type, mb, kernel: 0, low: 0 };
  return { type, mb, kernel: START + FOR_MB[type] * mb, low: START + LEAST_FOR_MB * mb };
}

const size = (mb: number) => (mb < 1 ? `${Math.ceil(mb * 1024)} KB` : mb < 1000 ? `${Math.round(mb)} MB` : `${+(mb / 1000).toFixed(1)} GB`);
const about = (n: number) => (+n.toPrecision(2)).toLocaleString("en-US");
const faceWord = (n: number) => (n === 1 ? "1 face" : `${n.toLocaleString("en-US")} faces`);
const SPLIT = "Export the changed subassembly from both revisions";

type Plan = { refuse: string } | { refuse?: undefined; kernel: number; both: boolean; stopped: (side: Side) => string };
// Nothing for a pair that needs no kernel. `refuse` is said instead of starting. Otherwise each kernel may grow to
// `kernel`, `stopped` is said when one asks for more, and `both` tells whether the device has room for two at once.
export function budget(old: Counted, now: Counted, device: Device): Plan | undefined {
  const files: [Side, Counted][] = [["old", old], ["new", now]], mb = old.mb + now.mb;
  const most = Math.max(old.kernel, now.kernel), least = Math.max(old.low, now.low);
  if (!most) return undefined;
  // Safari and Firefox do not say how much memory there is, and an iPad says that it is a Mac.
  const small = device.touch || (device.memory === undefined && device.touches > 1);
  const [page, forKernel, forMb] = small && device.apple && device.memory === undefined ? APPLE : USUAL;
  // What a kernel of this size takes from the device, and the kernel that a part of the device can hold.
  const need = (kernel: number) => page + forKernel * kernel + forMb * mb, held = (total: number) => (total - page - forMb * mb) / forKernel;
  const limit = Math.min(small ? PHONE : COMPUTER, device.memory === undefined ? Infinity : Math.max(LEAST, SHARE * device.memory));
  // The Action reads IGES and BREP with the same kernel, so it is no way out for them.
  const action = files.some(([, file]) => file.kernel && file.faces === undefined) ? "" : ", or try the GitHub Action";
  const advice = `${SPLIT}${small && USUAL[0] + least + USUAL[2] * mb <= COMPUTER ? ", or use a computer" : action}.`;
  for (const [side, file] of files)
    if (file.low > READER)
      return { refuse: `The ${side} file has about ${about(file.faces ?? 0)} faces and needs about ${size(file.kernel)} of memory. The reader in the browser handles ${size(READER)}. ${SPLIT}${action}.` };
  if (need(least) > limit)
    return { refuse: `These files need about ${size(need(most))} of memory to compare, and a comparison on this device may use ${size(limit)}. Nothing was started. ${advice}` };
  const fair = ROOM * need(most), kernel = held(Math.min(fair, limit));
  const stopped = (side: Side) => {
    if (fair > limit) return `Stopped: with the ${side} file this comparison needs more than the ${size(limit)} of memory that it may use on this device. Nothing was compared. ${advice}`;
    const file = side === "old" ? old : now, usual = file.faces === undefined ? `of ${size(file.mb)}` : `with ${faceWord(file.faces)}`;
    return `Stopped: reading the ${side} file took more than ${size(kernel)} of memory, far more than a file ${usual} should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again${action}.`;
  };
  return { kernel, stopped, both: need(2 * kernel) <= limit };
}
