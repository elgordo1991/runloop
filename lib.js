// Pure helpers: geometry, route stats, scoring, GPX. No DOM, so they can be tested in Node.

const R = 6371008.8; // Earth radius in metres
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export const KM = 1000;
export const MILE = 1609.344;

/** Distance in metres between two [lng, lat] points. */
export function haversine(a, b) {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Point reached by travelling distM metres from [lng, lat] on a bearing (degrees). */
export function destinationPoint(start, bearingDeg, distM) {
  const d = distM / R;
  const brng = toRad(bearingDeg);
  const lat1 = toRad(start[1]);
  const lng1 = toRad(start[0]);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng)
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
    );
  return [((toDeg(lng2) + 540) % 360) - 180, toDeg(lat2)];
}

/** Cumulative distance (m) at each coordinate. */
export function cumulative(coords) {
  const out = [0];
  for (let i = 1; i < coords.length; i++) out.push(out[i - 1] + haversine(coords[i - 1], coords[i]));
  return out;
}

/**
 * Elevation stats from [lng, lat, ele] coords.
 * Ascent uses a light moving-average and a 1 m hysteresis so GPS-style noise doesn't inflate it.
 * Max grade is measured over ~100 m windows (single-point spikes are meaningless for runners).
 */
export function elevationStats(coords) {
  const n = coords.length;
  if (n < 2 || coords[0].length < 3) return { ascent: 0, descent: 0, maxGrade: 0, minEle: 0, maxEle: 0, profile: [] };
  const dist = cumulative(coords);
  const raw = coords.map((c) => c[2]);
  const smooth = raw.map((_, i) => {
    let sum = 0, k = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) { sum += raw[j]; k++; }
    return sum / k;
  });

  let ascent = 0, descent = 0, ref = smooth[0];
  for (let i = 1; i < n; i++) {
    const diff = smooth[i] - ref;
    if (diff >= 1) { ascent += diff; ref = smooth[i]; }
    else if (diff <= -1) { descent -= diff; ref = smooth[i]; }
  }

  let maxGrade = 0, j = 0;
  for (let i = 0; i < n; i++) {
    while (j < n - 1 && dist[j] - dist[i] < 100) j++;
    const run = dist[j] - dist[i];
    if (run >= 80) maxGrade = Math.max(maxGrade, Math.abs(smooth[j] - smooth[i]) / run);
    if (j === n - 1 && run < 80) break;
  }

  return {
    ascent: Math.round(ascent),
    descent: Math.round(descent),
    maxGrade: Math.round(maxGrade * 1000) / 10, // percent, 1 dp
    minEle: Math.round(Math.min(...smooth)),
    maxEle: Math.round(Math.max(...smooth)),
    profile: smooth.map((e, i) => [dist[i], e]),
  };
}

// OpenRouteService extra_info codes
const PAVED = new Set([1, 3, 4, 5, 6, 14]);
const UNPAVED = new Set([2, 8, 9, 10, 11, 12, 15, 16, 17, 18]);
const BUSY_ROAD = new Set([1]); // "State Road": primary/secondary/trunk-class roads
const STREET = new Set([2, 3]); // road, street
const PATH = new Set([4, 5, 6, 7, 8]); // path, track, cycleway, footway, steps

/** Turn an ORS extras summary ([{value, distance}]) into shares of the route (0-1). */
function shares(summary, groups) {
  const total = (summary || []).reduce((s, x) => s + (x.distance || 0), 0) || 1;
  const out = {};
  for (const [name, set] of Object.entries(groups)) {
    out[name] = (summary || []).filter((x) => set.has(x.value)).reduce((s, x) => s + x.distance, 0) / total;
  }
  return out;
}

export function summariseExtras(extras = {}) {
  const surface = shares(extras.surface?.summary, { paved: PAVED, unpaved: UNPAVED });
  surface.unknown = Math.max(0, 1 - surface.paved - surface.unpaved);
  const way = shares(extras.waytype?.summary, { busyRoad: BUSY_ROAD, street: STREET, path: PATH });
  return { surface, way };
}

export function hillCategory(ascent, distM) {
  const perKm = ascent / Math.max(0.1, distM / KM);
  if (perKm < 8) return "flat";
  if (perKm < 20) return "rolling";
  return "hilly";
}

/**
 * Lower is better. Combines distance accuracy, safety (busy road share), terrain and hill match.
 */
export function scoreRoute(r, prefs, targetM) {
  const distErr = Math.abs(r.distance - targetM) / targetM;
  let score = distErr * 10 + Math.max(0, distErr - 0.05) * 40; // big penalty beyond ±5%
  score += r.extras.way.busyRoad * 6;
  if (prefs.terrain === "road") score += r.extras.surface.unpaved * 3;
  if (prefs.terrain === "trail") score += r.extras.surface.paved * 3;
  const perKm = r.elevation.ascent / Math.max(0.1, r.distance / KM);
  if (prefs.hills === "flat") score += perKm / 10;
  if (prefs.hills === "hilly") score += Math.max(0, 20 - perKm) / 10;
  if (prefs.hills === "rolling") score += Math.abs(perKm - 14) / 14;
  return score;
}

/** Fraction of a's sampled points within tolM of b. Used to drop near-duplicate routes. */
export function overlap(a, b, samples = 40, tolM = 40) {
  const pick = (c) => Array.from({ length: samples }, (_, i) => c[Math.floor((i * (c.length - 1)) / (samples - 1))]);
  const step = Math.max(1, Math.floor(b.length / 400));
  const sa = pick(a), sb = b.filter((_, i) => i % step === 0);
  let hits = 0;
  for (const p of sa) if (sb.some((q) => haversine(p, q) < tolM)) hits++;
  return hits / sa.length;
}

/** Pick up to n best-scoring routes that aren't near-copies of each other. */
export function pickDistinct(routes, n = 3, maxOverlap = 0.7) {
  const sorted = [...routes].sort((x, y) => x.score - y.score);
  const chosen = [];
  for (const r of sorted) {
    if (chosen.length >= n) break;
    if (chosen.every((c) => overlap(r.coords, c.coords) < maxOverlap)) chosen.push(r);
  }
  return chosen;
}

export function formatDistance(m, unit) {
  const v = m / (unit === "mi" ? MILE : KM);
  return `${v.toFixed(v < 10 ? 2 : 1)} ${unit}`;
}

export function formatElevation(m, unit) {
  return unit === "mi" ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`;
}

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

/** GPX 1.1 track. Garmin Connect imports this as a Course. */
export function buildGpx(name, coords) {
  const pts = coords
    .map((c) => `      <trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${c.length > 2 ? `<ele>${c[2].toFixed(1)}</ele>` : ""}</trkpt>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="RunLoop" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(name)}</name></metadata>
  <trk>
    <name>${esc(name)}</name>
    <type>running</type>
    <trkseg>
${pts}
    </trkseg>
  </trk>
</gpx>
`;
}
