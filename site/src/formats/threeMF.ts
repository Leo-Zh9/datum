import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { Matrix4 } from "three";
import type { ParsedPart } from "../approx/diff.ts";
import { damaged } from "./damaged.ts";
import { numbers, part } from "./parts.ts";
import type { Helpers } from "./helpers.ts";
import { nameCounter } from "./unfold.ts";
import { Unsupported } from "./unsupported.ts";

type Ref = { id: string; m: Matrix4; path?: string; disabled?: boolean };
type Object3MF = { name: string; unnamed: boolean; p: number[]; index: number[]; refs: Ref[] };
type Model3MF = ReturnType<typeof read>;
const scales = new Map(
  Object.entries({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }),
);

function refuse(): never {
  throw damaged("3MF");
}

const limit = 200 * 1024 * 1024; // two files of 158 MB need 1 GB of memory
const productionSpace = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06";
const isModel = /^3d\/.*\.model$/i;
function unzip(bytes: Uint8Array, wanted: RegExp) {
  let size = 0;
  let files: Record<string, Uint8Array> = {};
  try {
    files = unzipSync(bytes, {
      filter(file) {
        if (!wanted.test(file.name)) return false;
        size += file.originalSize;
        return size <= limit;
      },
    });
  } catch {
    refuse(); // the messages of the zip and XML readers do not name the file
  }
  if (size > limit) throw new Error(`The 3MF unpacks to ${Math.ceil(size / 1024 / 1024)} MB. Choose one that stays under 200 MB, or export single parts as STL.`);
  // The names of files in a package have no case.
  const found = new Map(Object.entries(files).map(([name, data]) => ["/" + name.toLowerCase(), data]));
  if (found.size < Object.keys(files).length) refuse();
  return found;
}

// Everything in the file but its triangles, pictures and dates, as text. Two files hold the same prints
// only when this is equal too. Null when it is not known.
//
// Slicer settings, painted triangles and extensions refer to triangles and vertices by their number, and
// can cut a body away or add to it. A file with any of these keeps its triangles in the text as well.
const pictures = /^(?:metadata|thumbnails?|auxiliaries)\/.*\.(?:png|jpe?g|webp)$/i;
const packaging = /^\[content_types\]\.xml$|(?:^|\/)_rels\//i;
const dates = /<metadata name="(?:Creation|Modification)Date"[^<>]*>[^<]*<\/metadata>\s*/g;
const plain = /<vertex(?:\s+[xyz]="[^"<>]*"){3}\s*\/>\s*|<triangle(?:\s+v[123]="[^"<>]*"){3}\s*\/>\s*/g;
const core = new Set(["model", "metadata", "metadatagroup", "resources", "basematerials", "base", "object", "mesh",
  "vertices", "triangles", "components", "component", "build", "item"]);
// Skip leading XML declaration, processing instructions and comments before stripping a known parsed
// unit attribute at real attribute boundaries on the root <model> opening tag (never inside quoted values).
const rootModel = /^((?:\s|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*)(<model(?=\s|>)(?:"[^"]*"|'[^']*'|[^>"'])*>)/;
const modelAttr = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const stripModelUnit = (source: string) =>
  source.replace(rootModel, (_, prefix: string, tag: string) =>
    prefix + tag.replace(modelAttr, (match, attr: string, dq: string | undefined, sq: string | undefined) =>
      attr === "unit" && scales.has(dq ?? sq ?? "") ? "" : match));

function besides(bytes: Uint8Array) {
  const latin1 = new TextDecoder("latin1"); // one character for each byte
  let size = 0,
    files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => !pictures.test(file.name) && (size += file.originalSize) <= limit,
    });
  } catch {
    return null;
  }
  if (size > limit) return null;
  let numbered = false;
  const whole: string[] = [],
    rest: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    let text = latin1.decode(data),
      left = text;
    if (isModel.test(name)) {
      text = text.replace(dates, "");
      left = stripModelUnit(text.replace(plain, ""));
      for (const [, tag] of left.matchAll(/<\/?([\w:.-]+)/g)) if (!core.has(tag)) numbered = true;
    } else if (!packaging.test(name)) numbered = true;
    whole.push(name, String(text.length), text);
    rest.push(name, String(left.length), left);
  }
  return (numbered ? whole : rest).join("\n");
}

function read(model: Uint8Array) {
  const objects = new Map<string, Object3MF>(),
    build: Ref[] = [];
  let current: Object3MF | undefined,
    scale = 0,
    refused = "",
    production: string[] = []; // the prefixes of the extension that lets a model use another one of its package
  const parser = new SaxesParser();
  parser.on("error", refuse);
  parser.on("doctype", () => {
    throw new Error("Unsupported XML declaration.");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    const element = name.split(":").pop();
    switch (element) {
      case "model":
        scale = scales.get(a.unit ?? "millimeter") ?? 0;
        if (!scale) throw new Error("Unsupported 3MF unit.");
        production = Object.keys(a).filter((k) => a[k] === productionSpace).map((k) => k.replace(/^xmlns:/, ""));
        if (a.requiredextensions?.trim().split(/\s+/).some((prefix) => !production.includes(prefix)))
          refused = "The 3MF model needs an extension. Export a plain 3MF model.";
        break;
      case "object":
        if (!a.id || objects.has(a.id) || current) throw new Error("Invalid 3MF object.");
        current = { name: a.name || "Object " + a.id, unnamed: !a.name, p: [], index: [], refs: [] };
        objects.set(a.id, current);
        break;
      case "vertex":
        for (const n of [a.x, a.y, a.z].map(Number)) {
          if (current && !Number.isFinite(n)) throw new Error("Invalid 3MF vertex.");
          current?.p.push(n);
        }
        break;
      case "triangle":
        for (const k of ["v1", "v2", "v3"]) {
          const id = Number(a[k]);
          if (!Number.isInteger(id) || id < 0 || id >= (current?.p.length ?? 0) / 3)
            throw new Error("Invalid 3MF triangle.");
          current!.index.push(id);
        }
        break;
      case "component":
      case "item": {
        const printable = element === "item" ? a.printable?.trim() : undefined;
        if (printable !== undefined && !["0", "1", "false", "true"].includes(printable)) refuse();
        const paths = Object.keys(a).filter((k) => k.endsWith(":path"));
        if (paths.some((k) => !production.includes(k.slice(0, -5)))) refused = "External 3MF components are unsupported.";
        const m = new Matrix4();
        if (a.transform) {
          const t = numbers(a.transform, 12);
          m.set(t[0], t[3], t[6], t[9], t[1], t[4], t[7], t[10], t[2], t[5], t[8], t[11], 0, 0, 0, 1);
        }
        (current?.refs ?? build).push({ id: a.objectid, m, path: a[paths[0]], disabled: printable === "0" || printable === "false" });
        break;
      }
    }
  });
  parser.on("closetag", (tag) => {
    if (tag.name.split(":").pop() === "object") current = undefined;
  });
  parser.write(new TextDecoder().decode(model)).close();
  return { objects, build, scale, refused };
}

// Which of several models is the one to print.
function start(rels: Uint8Array | undefined) {
  let target = "";
  if (!rels) return target;
  const parser = new SaxesParser();
  parser.on("error", refuse);
  parser.on("opentag", ({ name, attributes: a }) => {
    if (name.split(":").pop() === "Relationship" && a.Type?.endsWith("/3dmodel")) target = a.Target ?? "";
  });
  parser.write(new TextDecoder().decode(rels)).close();
  return "/" + target.replace(/^\//, "").toLowerCase();
}

// The slicers keep the names of the parts beside the models, and which of them are no bodies: what is cut away, and
// boxes that hold settings or steer the supports. In Bambu Studio and OrcaSlicer each part is an object. PrusaSlicer
// puts all of them into one mesh and says which triangles belong to which. The same file has the path of the source
// on the computer of its author, which must not go anywhere.
const purposes = new Map(Object.entries({
  negative_part: "negative part", modifier_part: "modifier", support_blocker: "support blocker", support_enforcer: "support enforcer",
  NegativeVolume: "negative part", ParameterModifier: "modifier", SupportBlocker: "support blocker", SupportEnforcer: "support enforcer",
}));
type Volume = { first: number; last: number; name?: string; help?: string };
function settings(config: Uint8Array | undefined) {
  const names = new Map<string, string>(), // by the number of an object, or of an object and its part
    helps = new Map<string, string>(),
    volumes = new Map<string, Volume[]>();
  if (!config) return { names, helps, volumes };
  let object = "",
    inside = "",
    volume: Volume | undefined;
  const parser = new SaxesParser();
  parser.on("error", refuse);
  parser.on("opentag", ({ name, attributes: a }) => {
    if (name === "volume") {
      volume = { first: Number(a.firstid), last: Number(a.lastid) };
      volumes.set(object, [...(volumes.get(object) ?? []), volume]);
    } else if (volume) {
      if (a.key === "name") volume.name = a.value;
      if (a.key === "volume_type") volume.help = purposes.get(a.value);
      if (a.key === "modifier" && a.value === "1") volume.help ??= "modifier"; // before there were kinds
    } else if (name === "object") object = inside = a.id;
    else if (name === "part") {
      inside = object + "/" + a.id;
      const help = purposes.get(a.subtype);
      if (help) helps.set(inside, help);
    } else if (name === "metadata" && a.key === "name" && a.value) names.set(inside, a.value);
  });
  parser.on("closetag", ({ name }) => {
    if (name === "volume") volume = undefined;
    if (name === "part") inside = object;
    if (name === "object") inside = "";
  });
  parser.write(new TextDecoder().decode(config)).close();
  return { names, helps, volumes };
}

// Some triangles of a mesh, with only the vertices that they use.
function piece({ p, index }: Object3MF, { first, last }: Volume) {
  const numbers = new Map<number, number>(),
    positions: number[] = [];
  const own = index.slice(3 * first, 3 * last + 3).map((i) => {
    if (!numbers.has(i)) {
      numbers.set(i, numbers.size);
      positions.push(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
    }
    return numbers.get(i)!;
  });
  return { p: positions, index: own };
}

export function threeMF(bytes: Uint8Array) {
  const models = new Map([...unzip(bytes, isModel)].map(([name, data]) => [name, read(data)]));
  if (!models.size) throw new Error("Missing 3MF model.");
  const beside = unzip(bytes, /^_rels\/\.rels$|^metadata\/(?:model_settings|slic3r_pe_model)\.config$/i);
  let slicer = settings(undefined),
    warning: string | undefined;
  try {
    slicer = settings(beside.get("/metadata/model_settings.config") ?? beside.get("/metadata/slic3r_pe_model.config"));
  } catch {
    warning = "The slicer settings in the 3MF are damaged. Names are missing, and negative parts and modifiers count as bodies.";
  }
  const { names, helps, volumes } = slicer;
  // Everything was read to its end first, so that a damaged file is reported as damaged.
  for (const { refused } of models.values()) if (refused) throw new Unsupported(refused);
  const root = models.size > 1 ? models.get(start(beside.get("/_rels/.rels"))) : [...models.values()][0];
  if (!root) throw new Unsupported("Use one self-contained 3MF model.");
  const { build, scale } = root;
  const parts: ParsedPart[] = [],
    helpers: Helpers = new Map(),
    meshes = new Map<Object3MF, (Partial<Volume> & { p: number[]; index: number[] })[]>(); // once for all copies
  // PrusaSlicer writes the second copy of an object as one of its own, which only points to the first.
  const first = (id: string) => {
    const o = root.objects.get(id), [only, ...more] = o?.refs ?? [];
    return o && !o.index.length && only && !more.length && only.path === undefined && !names.has(id) && volumes.has(only.id) ? only : undefined;
  };
  let size = 0,
    visits = 0;
  const countName = nameCounter();
  function visit(ref: Ref, from: Model3MF, world: Matrix4, path: string[], copy: number, top?: string, inside = new Matrix4()) {
    const at = ref.path === undefined ? from : models.get(ref.path.toLowerCase());
    if (!at) throw new Error("The 3MF uses a model that is not in the file. Export the parts as STL.");
    const o = at.objects.get(ref.id);
    if (!o || !scale || !(o.index.length || o.refs.length) || path.length > 64 || ++visits > 5000)
      throw new Error("Invalid or deeply nested 3MF assembly. Export the parts as STL.");
    if (at.scale !== scale) throw new Unsupported("The 3MF mixes units. Export the parts as STL.");
    const transform = world.clone().multiply(ref.m),
      within = top === undefined ? inside : inside.clone().multiply(ref.m), // in its object
      number = top === undefined ? ref.id : top + "/" + ref.id,
      name = names.get(number) ?? o.name;
    countName([...path, name]);
    if (o.index.length) {
      size += o.p.length + o.index.length;
      if (size > 24000000) throw new Error("3MF assembly is too large.");
      const listed = (top === undefined && volumes.get(ref.id)) || [];
      // Another program can have changed the mesh and left the list of its volumes as it was.
      const fits = listed.length && listed.every(({ first, last }, i) => first === (i ? listed[i - 1].last + 1 : 0) && last >= first) &&
        3 * listed.at(-1)!.last + 3 === o.index.length;
      if (!meshes.has(o)) meshes.set(o, fits ? listed.map((volume) => ({ ...piece(o, volume), ...volume })) : [{ p: o.p, index: o.index }]);
      for (const { p, index, help = helps.get(number), name: own } of meshes.get(o)!) {
        const parents = fits ? [...path, name] : path;
        if (help) {
          // The object that it belongs to counts, and where it is in there, but not where the object stands on the plate.
          const helper = { ...part(name, [], p, index, within, scale), owner: [...parents, copy].join("\n") };
          if (!helpers.get(help)?.push(helper)) helpers.set(help, [helper]);
        } else parts.push({ ...part(own || name, parents, p, index, transform, scale), unnamed: o.unnamed && !own && !names.has(number) });
      }
    }
    for (const child of o.refs) visit(child, at, transform, [...path, name], copy, top ?? ref.id, within);
  }
  const copies = new Map<string, number>(); // how many objects of a name there were before, as in two cubes
  let disabledItems = 0;
  for (const item of build) {
    if (item.disabled) {
      const from = item.path === undefined ? root : models.get(item.path.toLowerCase());
      if (!from?.objects.has(item.id)) refuse();
      disabledItems++;
      continue;
    }
    const copied = first(item.id),
      name = names.get(copied?.id ?? item.id) ?? "",
      copy = copies.get(name) ?? 0;
    copies.set(name, copy + 1);
    if (copied) visit(copied, root, item.m, [], copy);
    else visit(item, root, new Matrix4(), [], copy);
  }
  const text = besides(bytes);
  return { parts, helpers, disabledItems, warning, besides: text, unread: { what: "Colors, materials and slicer settings", text } };
}
