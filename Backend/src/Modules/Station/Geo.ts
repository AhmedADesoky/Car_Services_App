/** Geofence checks (BR-02). Coordinates are [lat, lng] in degrees. */
const EARTH_M = 6_371_000;

/** Local flat projection around the polygon's first point - accurate enough for areas of a few km. */
function project(points: Array<[number, number]>): Array<[number, number]> {
  const [lat0] = points[0];
  const k = Math.cos((lat0 * Math.PI) / 180);
  return points.map(([lat, lng]) => [((lng * Math.PI) / 180) * EARTH_M * k, ((lat * Math.PI) / 180) * EARTH_M]);
}

function areaM2(p: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i];
    const [x2, y2] = p[(i + 1) % p.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function segmentsCross(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export function distanceM(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** Returns problem codes; empty = valid. Rules: 3-50 points, not self-intersecting, area under 1 km². */
export function polygonProblems(points: Array<[number, number]>): string[] {
  if (points.length < 3 || points.length > 50) return ['POLYGON_POINTS'];
  const flat = project(points);
  const problems: string[] = [];
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      if (Math.abs(i - j) <= 1 || (i === 0 && j === flat.length - 1)) continue;   // neighbours share a point
      if (segmentsCross(flat[i], flat[(i + 1) % flat.length], flat[j], flat[(j + 1) % flat.length])) {
        problems.push('POLYGON_SELF_INTERSECTS');
        i = flat.length;
        break;
      }
    }
  }
  const area = areaM2(flat);
  if (area < 100) problems.push('POLYGON_TOO_SMALL');
  if (area > 1_000_000) problems.push('POLYGON_TOO_LARGE');
  return problems;
}

/** Ray casting on the local flat projection. points: [[lat, lng], ...] (closed implicitly). */
export function insidePolygon(point: [number, number], points: Array<[number, number]>): boolean {
  if (points.length < 3) return false;
  const flat = project([...points, point]);
  const [px, py] = flat.pop()!;
  let inside = false;
  for (let i = 0, j = flat.length - 1; i < flat.length; j = i++) {
    const [xi, yi] = flat[i];
    const [xj, yj] = flat[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface Fence { centerLat: number | null; centerLng: number | null; radiusM: number; polygon: Array<[number, number]> | null }

/** Inside the branch's check-in area: the polygon when one is drawn, else the circle. distanceM = to the centre. */
export function fenceCheck(point: [number, number], fence: Fence): { inside: boolean; distanceM: number | null } {
  const distance = fence.centerLat !== null && fence.centerLng !== null ? distanceM(point, [fence.centerLat, fence.centerLng]) : null;
  if (fence.polygon && fence.polygon.length >= 3) return { inside: insidePolygon(point, fence.polygon), distanceM: distance };
  return { inside: distance !== null && distance <= fence.radiusM, distanceM: distance };
}
