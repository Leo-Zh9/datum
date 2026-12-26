import type { Coordinates } from "./precision.ts";

// Corners of triangles are compared by place, because many formats write them for each triangle on
// their own. The number of a corner is made from its three coordinates as they are stored.
export const mix = (h: number, n: number) => {
  h = Math.imul(h ^ n, 0x9e3779b1);
  return h ^ (h >>> 15);
};

// The body that each triangle belongs to, by the number of one of its corners. An STL often has several
// bodies in one mesh.
export function bodiesOf({ positions, index }: { positions: Coordinates; index: Uint32Array }) {
  const [one, two] = [cornerNumbers(positions), cornerNumbers(positions, 11)], ids = new Map<number, number>(), next: number[] = [];
  const body = (i: number) => {
    const key = (one[i] >>> 0) * 2 ** 21 + (two[i] >>> 11);
    let n = ids.get(key);
    if (n === undefined) ids.set(key, (n = next.push(next.length) - 1));
    while (next[n] !== n) n = next[n] = next[next[n]];
    return n;
  };
  for (let t = 0; t < index.length; t += 3) for (const k of [1, 2]) next[body(index[t])] = body(index[t + k]);
  return Array.from({ length: index.length / 3 }, (_, t) => body(index[3 * t]));
}

export function cornerNumbers(positions: Coordinates, seed = 7) {
  // Use the same numeric representation for equal points across both buffer types.
  const word = new Float64Array(1), bits = new Int32Array(word.buffer);
  const numbers = new Int32Array(positions.length / 3);
  for (let i = 0, k = 0; i < numbers.length; i++) {
    let h = seed;
    for (let axis = 0; axis < 3; axis++, k++) {
      word[0] = positions[k] + 0; // -0 is 0
      h = mix(mix(h, bits[0]), bits[1]);
    }
    numbers[i] = h;
  }
  return numbers;
}
