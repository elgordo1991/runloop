import test from "node:test";
import assert from "node:assert/strict";
import {
  haversine, destinationPoint, elevationStats, summariseExtras, hillCategory,
  scoreRoute, pickDistinct, formatDistance, formatElevation, buildGpx, MILE,
} from "../lib.js";

const start = [-0.1276, 51.5072]; // London

test("haversine and destinationPoint agree", () => {
  const p = destinationPoint(start, 90, 2000);
  assert.ok(Math.abs(haversine(start, p) - 2000) < 1);
});

// Straight line north, 1 km, climbing 50 m evenly then flat back down.
function line(n, eleFn) {
  return Array.from({ length: n }, (_, i) => [...destinationPoint(start, 0, (i * 1000) / (n - 1)), eleFn(i / (n - 1))]);
}

test("elevation: steady 5% climb", () => {
  const s = elevationStats(line(101, (t) => 10 + 50 * t));
  assert.ok(Math.abs(s.ascent - 50) <= 2, `ascent ${s.ascent}`);
  assert.ok(s.descent <= 1);
  assert.ok(Math.abs(s.maxGrade - 5) < 0.6, `maxGrade ${s.maxGrade}`);
});

test("elevation: noise below 1 m does not add climb", () => {
  const s = elevationStats(line(201, (t) => 20 + (Math.round(t * 200) % 2) * 0.6));
  assert.ok(s.ascent <= 1, `ascent ${s.ascent}`);
});

test("extras summary shares", () => {
  const e = summariseExtras({
    surface: { summary: [{ value: 3, distance: 600 }, { value: 11, distance: 300 }, { value: 0, distance: 100 }] },
    waytype: { summary: [{ value: 1, distance: 200 }, { value: 3, distance: 300 }, { value: 7, distance: 500 }] },
  });
  assert.equal(e.surface.paved, 0.6);
  assert.equal(e.surface.unpaved, 0.3);
  assert.ok(Math.abs(e.surface.unknown - 0.1) < 1e-9);
  assert.equal(e.way.busyRoad, 0.2);
  assert.equal(e.way.path, 0.5);
});

test("extras summary tolerates missing data", () => {
  const e = summariseExtras(undefined);
  assert.equal(e.surface.paved, 0);
  assert.equal(e.way.busyRoad, 0);
});

test("hill categories", () => {
  assert.equal(hillCategory(20, 5000), "flat");
  assert.equal(hillCategory(60, 5000), "rolling");
  assert.equal(hillCategory(150, 5000), "hilly");
});

const mk = (distance, busy, ascent, coords) => ({
  distance, coords, elevation: { ascent },
  extras: { surface: { paved: 1, unpaved: 0 }, way: { busyRoad: busy, path: 0 } },
});

test("scoring prefers accurate, quiet routes", () => {
  const prefs = { terrain: "any", hills: "any" };
  const good = scoreRoute(mk(5000, 0, 20), prefs, 5000);
  const long = scoreRoute(mk(5600, 0, 20), prefs, 5000);
  const busy = scoreRoute(mk(5000, 0.5, 20), prefs, 5000);
  assert.ok(good < long && good < busy);
});

test("scoring follows hill preference", () => {
  const flat = mk(5000, 0, 10), hilly = mk(5000, 0, 150);
  assert.ok(scoreRoute(flat, { hills: "flat" }, 5000) < scoreRoute(hilly, { hills: "flat" }, 5000));
  assert.ok(scoreRoute(hilly, { hills: "hilly" }, 5000) < scoreRoute(flat, { hills: "hilly" }, 5000));
});

test("pickDistinct drops near-duplicates", () => {
  const a = line(50, () => 0);
  const east = Array.from({ length: 50 }, (_, i) => destinationPoint(start, 90, i * 20));
  const routes = [
    { ...mk(5000, 0, 0, a), score: 1 },
    { ...mk(5000, 0, 0, a.map((c) => [c[0] + 0.00001, c[1]])), score: 2 },
    { ...mk(5000, 0, 0, east), score: 3 },
  ];
  const picked = pickDistinct(routes, 3);
  assert.equal(picked.length, 2);
  assert.equal(picked[1].score, 3);
});

test("formatting", () => {
  assert.equal(formatDistance(5000, "km"), "5.00 km");
  assert.equal(formatDistance(10 * MILE, "mi"), "10.0 mi");
  assert.equal(formatElevation(100, "mi"), "328 ft");
  assert.equal(formatElevation(100, "km"), "100 m");
});

test("GPX is a valid track with escaped name", () => {
  const g = buildGpx("5 km <loop> & more", [[-0.1, 51.5, 12.34], [-0.11, 51.51, 13]]);
  assert.match(g, /<trkpt lat="51.500000" lon="-0.100000"><ele>12.3<\/ele><\/trkpt>/);
  assert.match(g, /5 km &lt;loop&gt; &amp; more/);
  assert.equal((g.match(/<trkpt /g) || []).length, 2);
});
