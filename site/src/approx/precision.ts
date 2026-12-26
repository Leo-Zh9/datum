import { finest } from "../formats/settings.ts";

// Keep the ordinary mesh path compact, but never round a source or a transformed
// coordinate to a float32 if that would consume a material amount of the finest
// comparison threshold (1 micron). The test is in millimeters.
export type Coordinates = Float32Array | Float64Array;
export const maxRounding = finest / 64;

export function compact(values: Float64Array): Coordinates {
  for (const v of values)
    if (Math.abs(v) * 2 ** -24 > maxRounding) return values;
  return new Float32Array(values);
}

// Rendering and packed reports use Float32. Move a high-precision mesh to a
// local frame before that conversion, retaining its world placement separately.
// Face indices and barycentric change marks are independent of this translation.
export function renderCoordinates(positions: Coordinates) {
  const origin = positions instanceof Float64Array && positions.length ? [positions[0], positions[1], positions[2]] : [0, 0, 0];
  return {
    positions: positions instanceof Float32Array ? positions : Float32Array.from(positions, (v, i) => v - origin[i % 3]),
    m: [1, 0, 0, origin[0], 0, 1, 0, origin[1], 0, 0, 1, origin[2]],
  };
}

// The magnitude-dependent uncertainty of *stored* numbers, not a fraction of
// how far the model is from the coordinate origin.
export function numericNoise(a: Coordinates, b: Coordinates) {
  return Math.max(...[a, b].map((p) => {
    let reach = 0;
    for (const v of p) reach = Math.max(reach, Math.abs(v));
    return reach * (p instanceof Float64Array ? 8 * Number.EPSILON : 2 ** -23);
  }));
}
