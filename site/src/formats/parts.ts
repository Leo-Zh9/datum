import { maxParts } from "./limits.ts";
import { BufferGeometry, Matrix4, Mesh, Object3D, Vector3 } from "three";
import { compact } from "../approx/precision.ts";
import type { ParsedPart } from "../approx/diff.ts";
import type { Painted } from "./colors.ts";
import type { Look } from "./look.ts";
import { atRest } from "./bones.ts";
import { instanceId } from "./shapes.ts";
import { Unsupported } from "./unsupported.ts";

export function part(
  name: string,
  path: string[],
  positions: ArrayLike<number>,
  index: ArrayLike<number> | undefined,
  matrix: Matrix4,
  scale: number,
  object: object = positions, // the same one for every copy
): ParsedPart {
  const p = new Float64Array(positions.length);
  const v = new Vector3();
  for (let i = 0; i < p.length; i += 3) v.fromArray(positions, i).applyMatrix4(matrix).multiplyScalar(scale).toArray(p, i);
  const idx = index ? Uint32Array.from(index) : Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  if (matrix.determinant() < 0) for (let i = 0; i < idx.length; i += 3) [idx[i], idx[i + 1]] = [idx[i + 1], idx[i]];
  return { name, node: name, path: [...path, name], positions: compact(p), index: idx, shape: instanceId(object, matrix) };
}

export function fromGeometry(g: BufferGeometry, name: string, matrix: Matrix4, scale: number, path: string[] = []) {
  const a = g.getAttribute("position");
  if (!a) throw new Error("Missing mesh vertices.");
  const p = new Float64Array(a.count * 3);
  for (let i = 0; i < a.count; i++) p.set([a.getX(i), a.getY(i), a.getZ(i)], 3 * i);
  return part(name, path, p, g.index?.array, matrix, scale, g);
}

// One part that holds the triangles of all the given ones.
export function join(parts: ParsedPart[]): ParsedPart {
  if (parts.length === 1) return parts[0];
  const ArrayType = parts.some((p) => p.positions instanceof Float64Array) ? Float64Array : Float32Array;
  const positions = new ArrayType(parts.reduce((sum, p) => sum + p.positions.length, 0));
  const index = new Uint32Array(parts.reduce((sum, p) => sum + p.index.length, 0));
  let vertex = 0,
    face = 0;
  for (const p of parts) {
    positions.set(p.positions, vertex);
    for (const i of p.index) index[face++] = i + vertex / 3;
    vertex += p.positions.length;
  }
  const undrawn = parts.reduce((sum, p) => sum + (p.undrawn ?? 0), 0);
  return { ...parts[0], positions, index, look: parts.flatMap((p) => p.look ?? []), shape: parts.map((p) => p.shape).join(";"), undrawn, painted: parts.every((p) => p.painted) ? parts.flatMap((p) => p.painted!) : undefined };
}

// Meshes with the same owner make one part, which takes its name and place in the tree.
export function fromScene(root: Object3D, scale: number, owner = (mesh: Object3D) => mesh, look?: (mesh: Mesh) => Look, painted?: (mesh: Mesh) => Painted) {
  const parts = new Map<Object3D, ParsedPart[]>();
  root.updateMatrixWorld(true);
  let vertices = 0;
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    if ("isInstancedMesh" in o || o.morphTargetInfluences?.length)
      throw new Unsupported("Export the model without morph targets.");
    vertices += o.geometry.attributes.position.count;
    const top = owner(o);
    if (vertices > 6000000 || (parts.size >= maxParts && !parts.has(top))) throw new Error("The scene is too large.");
    const path: string[] = [];
    for (let node = top.parent; node && node !== root; node = node.parent) if (node.name) path.unshift(node.name);
    const mesh = fromGeometry(atRest(o), top.name || "Mesh", o.matrixWorld, scale, path);
    if (!top.name) mesh.unnamed = true;
    if (look) mesh.look = [look(o)];
    if (painted) mesh.painted = painted(o);
    if (!parts.get(top)?.push(mesh)) parts.set(top, [mesh]);
  });
  return { parts: [...parts.values()].map(join) };
}

export function numbers(value: string | undefined, n: number) {
  const v = value?.trim().split(/\s+/).map(Number);
  if (!value?.trim() || !v || v.length !== n || !v.every(Number.isFinite))
    throw new Error("Missing or invalid numeric value.");
  return v;
}
