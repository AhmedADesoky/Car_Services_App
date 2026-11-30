import { z } from 'zod';

const MICRODEGREES = 1_000_000;
const REVOLUTION = 360 * MICRODEGREES;
const TO_RADIANS = Math.PI / (180 * MICRODEGREES);
const EARTH_RADIUS_METERS = 6_371_008.8;

const roundedDegrees = (degrees: number) => Math.round(degrees * MICRODEGREES) / MICRODEGREES;
const point = z
  .object({
    latitude: z.number().min(-90).max(90).transform(roundedDegrees),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .transform((degrees) => {
        const rounded = roundedDegrees(degrees);
        return rounded === 180 ? -180 : rounded;
      }),
  })
  .strict();

type Point = z.output<typeof point>;
type Vertex = { latitude: number; longitude: number };

function orientation(a: Vertex, b: Vertex, c: Vertex): bigint {
  return (
    BigInt(b.longitude - a.longitude) * BigInt(c.latitude - a.latitude) -
    BigInt(b.latitude - a.latitude) * BigInt(c.longitude - a.longitude)
  );
}

function within(a: Vertex, b: Vertex, p: Vertex): boolean {
  return (
    p.latitude >= Math.min(a.latitude, b.latitude) &&
    p.latitude <= Math.max(a.latitude, b.latitude) &&
    p.longitude >= Math.min(a.longitude, b.longitude) &&
    p.longitude <= Math.max(a.longitude, b.longitude)
  );
}

function segmentsIntersect(a: Vertex, b: Vertex, c: Vertex, d: Vertex): boolean {
  const abc = orientation(a, b, c);
  const abd = orientation(a, b, d);
  const cda = orientation(c, d, a);
  const cdb = orientation(c, d, b);
  if (abc === 0n && within(a, b, c)) return true;
  if (abd === 0n && within(a, b, d)) return true;
  if (cda === 0n && within(c, d, a)) return true;
  if (cdb === 0n && within(c, d, b)) return true;
  return abc * abd < 0n && cda * cdb < 0n;
}

function polygonProblem(points: Point[]): string | undefined {
  const origin = Math.round(points[0].longitude * MICRODEGREES);
  const vertices: Vertex[] = points.map(({ latitude, longitude }) => {
    const lng = Math.round(longitude * MICRODEGREES);
    return {
      latitude: Math.round(latitude * MICRODEGREES),
      longitude: lng + Math.round((origin - lng) / REVOLUTION) * REVOLUTION,
    };
  });
  const longitudes = vertices.map(({ longitude }) => longitude);
  if (
    Math.max(...longitudes) - Math.min(...longitudes) >= REVOLUTION / 2 ||
    vertices.some(({ latitude }) => Math.abs(latitude) === 90 * MICRODEGREES)
  ) {
    return 'Polygon edges must have unambiguous longitude and avoid the poles';
  }
  if (new Set(vertices.map(({ latitude, longitude }) => `${latitude},${longitude}`)).size !== vertices.length) {
    return 'Polygon vertices must be distinct';
  }

  const length = vertices.length;
  const latitudeOrigin = Math.sin(vertices[0].latitude * TO_RADIANS);
  let area = 0;
  for (let i = 0; i < length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % length];
    const previous = vertices[(i + length - 1) % length];
    if (orientation(previous, a, b) === 0n && !within(previous, b, a)) {
      return 'Polygon edges must not overlap';
    }
    for (let j = i + 2; j < length; j++) {
      if (i === 0 && j === length - 1) continue;
      if (segmentsIntersect(a, b, vertices[j], vertices[(j + 1) % length])) {
        return 'Polygon edges must not intersect';
      }
    }

    // Integrate sin(latitude) d(longitude) along each edge of the closed boundary.
    const halfLatitudeChange = ((b.latitude - a.latitude) * TO_RADIANS) / 2;
    const averageSin =
      Math.sin(((a.latitude + b.latitude) * TO_RADIANS) / 2) *
      (halfLatitudeChange ? Math.sin(halfLatitudeChange) / halfLatitudeChange : 1);
    area += (averageSin - latitudeOrigin) * (b.longitude - a.longitude) * TO_RADIANS;
  }
  const squareMeters = Math.abs(area) * EARTH_RADIUS_METERS ** 2;
  if (squareMeters === 0 || squareMeters >= 1_000_000) return 'Polygon area must be positive and below 1 km²';
}

const polygon = z
  .array(point)
  .min(3)
  .max(50)
  .superRefine((points, context) => {
    if (points.length < 3 || points.length > 50) return;
    const problem = polygonProblem(points);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });

export const Geofence = z.union([
  z.object({ center: point, radiusMeters: z.int().min(30).max(1000).default(100) }).strict(),
  z.object({ polygon }).strict(),
]);
export type Branch_Geofence = z.output<typeof Geofence>;
