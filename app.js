import {
  KM, MILE, destinationPoint, elevationStats, summariseExtras, hillCategory, scoreRoute,
  pickDistinct, formatDistance, formatElevation, buildGpx,
} from "./lib.js?v=7";

/* ---------- storage (wrapped: private modes can throw) ---------- */
const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

const state = {
  apiKey: store.get("runloop.apiKey", ""),
  prefs: { unit: "km", shape: "loop", terrain: "any", hills: "any", ...store.get("runloop.prefs", {}) },
  distance: store.get("runloop.distance", 5),
  start: store.get("runloop.start", null), // [lng, lat]
  routes: [],
  selected: 0,
  saved: store.get("runloop.saved", []),
  busy: false,
  view: "plan",
};

const COLORS = ["#ff5a36", "#1f3bff", "#00a88f"];
const LETTERS = ["A", "B", "C"];
const PRESETS = { km: [5, 10, 15, 21.1], mi: [3, 5, 10, 13.1] };
const PRESET_NAMES = { 21.1: "Half", 13.1: "Half" };
const $ = (s) => document.querySelector(s);
const unitM = () => (state.prefs.unit === "mi" ? MILE : KM);
const isWide = () => matchMedia("(min-width: 900px)").matches;

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

/* ---------- map ---------- */
const map = L.map("map", { zoomControl: false, attributionControl: true }).setView([54.3, -2.5], 6);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Routes <a href="https://openrouteservice.org">openrouteservice</a>',
}).addTo(map);

const startIcon = L.divIcon({ className: "", html: '<div class="start-pin"></div>', iconSize: [22, 22], iconAnchor: [11, 11] });
let startMarker = null;
let routeLayers = [];

function mapPadding() {
  if (isWide()) return { paddingTopLeft: [440, 40], paddingBottomRight: [40, 40] };
  const sheetH = $("#sheet").offsetHeight;
  return { paddingTopLeft: [24, 84], paddingBottomRight: [24, sheetH + 24] };
}

function setStart(lngLat, { pan = true, label } = {}) {
  state.start = lngLat;
  store.set("runloop.start", lngLat);
  const ll = [lngLat[1], lngLat[0]];
  if (!startMarker) {
    startMarker = L.marker(ll, { icon: startIcon, draggable: true, keyboard: false }).addTo(map);
    startMarker.on("dragend", () => {
      const p = startMarker.getLatLng();
      setStart([p.lng, p.lat], { pan: false, label: "dropped pin" });
    });
  } else startMarker.setLatLng(ll);
  if (pan) map.setView(ll, Math.max(map.getZoom(), 14));
  const hint = $("#startHint");
  hint.textContent = `Starting from ${label || "your pin"}. Drag the pin to adjust.`;
  hint.classList.add("set");
}

map.on("click", (e) => {
  if (state.busy || state.view !== "plan") return;
  setStart([e.latlng.lng, e.latlng.lat], { pan: false, label: "dropped pin" });
});

function clearRoutes() {
  routeLayers.forEach((l) => l.remove());
  routeLayers = [];
}

function drawRoutes({ fit = true } = {}) {
  clearRoutes();
  // Unselected routes first, then the selected one on top with a white casing.
  const order = state.routes.map((_, i) => i).filter((i) => i !== state.selected).concat(state.selected);
  for (const i of order) {
    const r = state.routes[i];
    if (!r) continue;
    const sel = i === state.selected;
    const lls = r.coords.map((c) => [c[1], c[0]]);
    if (sel) routeLayers.push(L.polyline(lls, { color: "#fff", weight: 10, opacity: 0.9, interactive: false }).addTo(map));
    const line = L.polyline(lls, { color: COLORS[i], weight: sel ? 6 : 4, opacity: sel ? 1 : 0.35 }).addTo(map);
    line.on("click", (ev) => { L.DomEvent.stop(ev); selectRoute(i, { scrollCard: true }); });
    routeLayers.push(line);
  }
  const sel = state.routes[state.selected];
  if (sel && state.start) {
    const a = [state.start[1], state.start[0]], b = [sel.coords[0][1], sel.coords[0][0]];
    if (map.distance(a, b) > 15) routeLayers.push(L.polyline([a, b], { color: COLORS[state.selected], weight: 3, dashArray: "2 7", opacity: 0.9, interactive: false }).addTo(map));
  }
  const r = sel;
  if (r && fit) map.fitBounds(L.latLngBounds(r.coords.map((c) => [c[1], c[0]])), mapPadding());
}

/* ---------- OpenRouteService ---------- */
class OrsError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// OpenRouteService moved from api.openrouteservice.org to api.heigit.org (old host switched off Nov 2026).
const ORS_BASE = "https://api.heigit.org";

async function ors(path, body) {
  if (!state.apiKey) throw new OrsError(0, "Add your OpenRouteService API key in Settings first.");
  let res;
  try {
    res = await fetch(`${ORS_BASE}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: state.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json, application/geo+json",
    },
    body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // OpenRouteService answers an unknown key without CORS headers, so the browser only sees a network failure.
    throw new OrsError(0, navigator.onLine === false
      ? "You're offline. Connect to the internet and try again."
      : "Couldn't reach OpenRouteService. This usually means the API key is wrong. Re-paste it in Settings.");
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`, code;
    try {
      const j = await res.json();
      msg = j.error?.message || j.error || j.message || msg;
      code = j.error?.code;
    } catch { /* not JSON */ }
    if (res.status === 401 || res.status === 403) msg = "OpenRouteService rejected the API key. Check it in Settings.";
    if (res.status === 429) msg = "OpenRouteService rate limit hit. Wait a minute and try again.";
    throw new OrsError(res.status, typeof msg === "string" ? msg : JSON.stringify(msg), code);
  }
  return res.json();
}

const profileFor = (prefs) => (prefs.terrain === "trail" ? "foot-hiking" : "foot-walking");

function weightingsFor(prefs) {
  // "quiet" favours quieter streets, "green" favours parks and green space. Both 0..1.
  if (prefs.terrain === "trail") return { green: 1, quiet: 1 };
  if (prefs.terrain === "road") return { quiet: 1 };
  return { green: 0.5, quiet: 1 };
}

let weightingsSupported = true;

async function directions(prefs, coordinates, roundTrip) {
  const body = {
    coordinates,
    elevation: true,
    instructions: false,
    extra_info: ["surface", "waytype", "steepness"],
    options: { avoid_features: ["ferries", "fords"] },
  };
  if (roundTrip) body.options.round_trip = roundTrip;
  if (weightingsSupported) body.options.profile_params = { weightings: weightingsFor(prefs) };
  try {
    return await ors(`/openrouteservice/v2/directions/${profileFor(prefs)}/geojson`, body);
  } catch (e) {
    // If the server doesn't accept the green/quiet weightings, carry on without them.
    if (e.status === 400 && weightingsSupported && /weight|profile_params|green|quiet/i.test(e.message)) {
      weightingsSupported = false;
      return directions(prefs, coordinates, roundTrip);
    }
    throw e;
  }
}

function featureToRoute(fc) {
  const f = fc.features?.[0];
  if (!f) throw new OrsError(404, "No route returned");
  return {
    coords: f.geometry.coordinates,
    distance: f.properties.summary?.distance ?? 0,
    extras: summariseExtras(f.properties.extras),
  };
}

function finishRoute(r, kind, prefs, target) {
  r.kind = kind;
  r.elevation = elevationStats(r.coords);
  r.hill = hillCategory(r.elevation.ascent, r.distance);
  r.score = scoreRoute(r, prefs, target);
  return r;
}

const notRoutable = (e) => e.status === 404 || [2009, 2010, 2099].includes(e.code) || /routable|could not find/i.test(e.message);

// ORS loop lengths often overshoot (5 km asked can come back ~9 km), so learn the
// requested/actual ratio from each attempt and start later candidates from it.
let loopFactor = 1;

async function loopCandidate(prefs, target, seed, points) {
  let length = target * loopFactor, best = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = featureToRoute(await directions(prefs, [state.start], { length: Math.round(length), points, seed }));
    if (r.distance > 0) loopFactor = Math.min(2, Math.max(0.3, loopFactor * 0.5 + (length / r.distance) * 0.5));
    if (!best || Math.abs(r.distance - target) < Math.abs(best.distance - target)) best = r;
    if (Math.abs(r.distance - target) / target <= 0.03) break;
    length *= Math.min(1.8, Math.max(0.4, target / Math.max(1, r.distance)));
  }
  return finishRoute(best, "loop", prefs, target);
}

async function outBackCandidate(prefs, target, bearing) {
  let far = (target / 2) * 0.7, best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const dest = destinationPoint(state.start, bearing, far);
    const leg = featureToRoute(await directions(prefs, [state.start, dest]));
    const total = leg.distance * 2;
    if (!best || Math.abs(total - target) < Math.abs(best.total - target)) best = { leg, total };
    if (Math.abs(total - target) / target <= 0.03) break;
    far *= Math.min(1.6, Math.max(0.6, target / 2 / Math.max(1, leg.distance)));
  }
  const { leg } = best;
  const back = leg.coords.slice(0, -1).reverse();
  const r = { coords: leg.coords.concat(back), distance: leg.distance * 2, extras: leg.extras };
  return finishRoute(r, "outback", prefs, target);
}

/** Run async tasks with limited concurrency, keeping successes. */
async function runPool(tasks, limit, onDone) {
  const results = [], errors = [];
  let i = 0;
  async function worker() {
    while (i < tasks.length) {
      const t = tasks[i++];
      try { results.push(await t()); } catch (e) { errors.push(e); }
      onDone?.(results.length + errors.length, tasks.length);
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return { results, errors };
}

async function findRoutes(onProgress) {
  const prefs = state.prefs;
  loopFactor = 1;
  const target = state.distance * unitM();
  if (!state.start) throw new OrsError(0, "Set a start point first: search, use your location, or tap the map.");
  if (!(target >= 1000 && target <= 50000)) throw new OrsError(0, `Pick a distance between ${prefs.unit === "mi" ? "0.7 and 31 miles" : "1 and 50 km"}.`);

  const base = Math.floor(Math.random() * 10000);
  const offset = Math.random() * 360;
  const tasks = Array.from({ length: 5 }, (_, k) =>
    prefs.shape === "loop"
      ? () => loopCandidate(prefs, target, base + k * 17, 3 + (k % 3))
      : () => outBackCandidate(prefs, target, (offset + k * 72) % 360)
  );

  const { results, errors } = await runPool(tasks, 2, onProgress);
  if (!results.length) {
    const e = errors[0];
    if (e && notRoutable(e)) throw new OrsError(404, "No paths found near that start. Move the pin onto a road or path.");
    throw e || new OrsError(0, "No routes found.");
  }
  return pickDistinct(results, 3);
}

/* ---------- views ---------- */
function showView(name) {
  state.view = name;
  $("#sheet").dataset.view = name;
  for (const v of ["plan", "results", "saved"]) $(`#view-${v}`).hidden = v !== name;
  $("#sheet").scrollTop = 0;
}

/* ---------- rendering ---------- */
const pct = (x) => `${Math.round(x * 100)}%`;
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));

function routeName(r, i) {
  const shape = r.kind === "loop" ? "loop" : "out and back";
  return `RunLoop ${formatDistance(r.distance, state.prefs.unit)} ${shape}${i != null ? ` ${LETTERS[i]}` : ""}`;
}

function distParts(m, unit) {
  const [v, u] = formatDistance(m, unit).split(" ");
  return `${v}<small>${u}</small>`;
}

function cardHtml(r, i, { saved = false } = {}) {
  const unit = saved ? r.unit : state.prefs.unit;
  const target = saved ? null : state.distance * (unit === "mi" ? MILE : KM);
  const offBy = target ? (r.distance - target) / target : 0;
  const offTxt = target && Math.abs(offBy) > 0.02 ? `<span class="off">${offBy > 0 ? "+" : "−"}${Math.abs(Math.round(offBy * 100))}%</span>` : "";
  const s = r.extras.surface;
  const busy = r.extras.way.busyRoad;
  const color = saved ? "#0e1330" : COLORS[i];
  const badge = saved ? (r.kind === "loop" ? "↻" : "⇄") : LETTERS[i];
  const isSaved = !saved && state.saved.some((x) => x.sourceKey && x.sourceKey === r.key);
  return `
  <article class="card ${!saved && i === state.selected ? "selected" : ""}" style="--c:${color}" data-i="${i}">
    <div class="card-top">
      <span class="badge" aria-hidden="true">${badge}</span>
      <span class="card-dist">${distParts(r.distance, unit)}${offTxt}</span>
      <span class="hill">${r.hill} · ${r.kind === "loop" ? "loop" : "out &amp; back"}</span>
    </div>
    ${saved ? `<div class="fine" style="margin:6px 0 0">${esc(r.name)}</div>` : ""}
    <div class="figs">
      <div class="fig"><b>${formatElevation(r.elevation.ascent, unit)}</b><span>Climb</span></div>
      <div class="fig"><b>${r.elevation.maxGrade}%</b><span>Steepest</span></div>
      <div class="fig"><b>${pct(r.extras.way.path)}</b><span>On paths</span></div>
    </div>
    <canvas class="elev" data-i="${i}" aria-label="Elevation profile"></canvas>
    ${s.unknown > 0.85
      ? `<div class="surface-legend"><span>No surface data for these paths</span></div>`
      : `<div class="surface" aria-hidden="true">
      <i class="paved" style="width:${s.paved * 100}%"></i><i class="unpaved" style="width:${s.unpaved * 100}%"></i>
    </div>
    <div class="surface-legend"><span><b>${pct(s.paved)}</b> paved</span><span><b>${pct(s.unpaved)}</b> trail or unpaved</span>${s.unknown > 0.15 ? `<span><b>${pct(s.unknown)}</b> unknown</span>` : ""}</div>`}
    ${busy > 0.05 ? `<div class="warn">About ${pct(busy)} runs along main roads. Check for pavements.</div>` : ""}
    <div class="actions">
      <button class="garmin" data-act="garmin" data-i="${i}">Send to Garmin</button>
      <button data-act="gpx" data-i="${i}" aria-label="Download GPX">GPX</button>
      ${saved
        ? `<button data-act="delete" data-i="${i}">Delete</button>`
        : `<button data-act="save" data-i="${i}" class="${isSaved ? "saved-on" : ""}" ${isSaved ? "disabled" : ""}>${isSaved ? "Saved" : "Save"}</button>`}
    </div>
  </article>`;
}

function drawElevation(canvas, r, unit, color) {
  const prof = r.elevation.profile;
  if (!prof?.length || !canvas.clientWidth) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const maxD = prof[prof.length - 1][0] || 1;
  let lo = r.elevation.minEle, hi = r.elevation.maxEle;
  if (hi - lo < 20) { const mid = (hi + lo) / 2; lo = mid - 10; hi = mid + 10; }
  const padT = 14, padB = 2;
  const x = (d) => (d / maxD) * w;
  const y = (e) => padT + (1 - (e - lo) / (hi - lo)) * (h - padT - padB);
  const grad = ctx.createLinearGradient(0, padT, 0, h);
  grad.addColorStop(0, color + "40");
  grad.addColorStop(1, color + "05");
  ctx.beginPath();
  ctx.moveTo(0, h);
  prof.forEach(([d, e]) => ctx.lineTo(x(d), y(e)));
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.beginPath();
  prof.forEach(([d, e], k) => (k ? ctx.lineTo(x(d), y(e)) : ctx.moveTo(x(d), y(e))));
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.fillStyle = "#5b6280";
  ctx.font = "600 11px Barlow, system-ui, sans-serif";
  const label = `${formatElevation(lo, unit)} – ${formatElevation(hi, unit)}`;
  ctx.fillText(label, w - ctx.measureText(label).width, 10);
}

function renderDots() {
  $("#dots").innerHTML = state.routes.map((_, i) => `<i class="${i === state.selected ? "on" : ""}"></i>`).join("");
}

function renderResults() {
  const el = $("#results");
  el.innerHTML = state.routes.map((r, i) => cardHtml(r, i)).join("");
  el.querySelectorAll("canvas.elev").forEach((c) => drawElevation(c, state.routes[+c.dataset.i], state.prefs.unit, COLORS[+c.dataset.i]));
  const shape = state.prefs.shape === "loop" ? "loops" : "out & backs";
  $("#resultsTitle").textContent = `${state.distance} ${state.prefs.unit === "mi" ? "mile" : "km"} ${shape}`;
  renderDots();
}

function renderSaved() {
  const el = $("#savedList");
  if (!state.saved.length) { el.innerHTML = `<p class="empty">Routes you save appear here, ready to send to your watch again.</p>`; return; }
  el.innerHTML = state.saved.map((r, i) => cardHtml(r, i, { saved: true })).join("");
  el.querySelectorAll("canvas.elev").forEach((c) => { const r = state.saved[+c.dataset.i]; drawElevation(c, r, r.unit, "#0e1330"); });
}

function selectRoute(i, { scrollCard = false } = {}) {
  if (i === state.selected && !scrollCard) return;
  state.selected = i;
  document.querySelectorAll("#results .card").forEach((c, k) => c.classList.toggle("selected", k === i));
  renderDots();
  drawRoutes();
  if (scrollCard && !isWide()) {
    const card = $("#results").children[i];
    card?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "start" });
  }
}

// Swiping the cards selects the route on the map.
let scrollTimer;
$("#results").addEventListener("scroll", () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    const el = $("#results");
    const first = el.children[0];
    if (!first || isWide()) return;
    const i = Math.round(el.scrollLeft / (first.offsetWidth + 12));
    if (i !== state.selected && state.routes[i]) selectRoute(i);
  }, 90);
});

/* ---------- export ---------- */
function gpxFile(r, name) {
  const fname = name.replace(/[^\w.-]+/g, "_").replace(/_+/g, "_") + ".gpx";
  return new File([buildGpx(name, r.coords)], fname, { type: "application/gpx+xml" });
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: file.name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function sendToGarmin(r, name) {
  const file = gpxFile(r, name);
  // Some share sheets reject the GPX MIME type, so fall back to generic XML before downloading.
  const candidates = [file, new File([file], file.name, { type: "application/xml" })];
  for (const f of candidates) {
    if (navigator.canShare?.({ files: [f] })) {
      try {
        await navigator.share({ files: [f], title: name });
        toast("In Garmin Connect, open the course, tap ⋯, then Send to Device.", 5000);
      } catch (e) {
        if (e.name !== "AbortError") { download(file); toast("Couldn't open the share sheet, so the GPX was downloaded."); }
      }
      return;
    }
  }
  download(file);
  toast("GPX downloaded. Import it in Garmin Connect under Courses.", 5000);
}

/* ---------- saved ---------- */
function compact(r) {
  return {
    kind: r.kind, distance: Math.round(r.distance), extras: r.extras, hill: r.hill,
    elevation: { ...r.elevation, profile: r.elevation.profile.filter((_, k, a) => k % Math.ceil(a.length / 300) === 0 || k === a.length - 1) },
    coords: r.coords.map((c) => [+c[0].toFixed(5), +c[1].toFixed(5), c[2] != null ? +c[2].toFixed(1) : 0]),
  };
}

function saveRoute(r, i) {
  const entry = { ...compact(r), id: Date.now(), sourceKey: r.key, name: routeName(r), unit: state.prefs.unit, savedAt: new Date().toISOString() };
  state.saved.unshift(entry);
  if (!store.set("runloop.saved", state.saved)) { state.saved.shift(); toast("Couldn't save: this device's storage is full or unavailable."); return; }
  const btn = document.querySelector(`#results [data-act=save][data-i="${i}"]`);
  if (btn) { btn.textContent = "Saved"; btn.classList.add("saved-on"); btn.disabled = true; }
  toast(`Route ${LETTERS[i]} saved.`);
}

/* ---------- plan form ---------- */
function syncSegs() {
  document.querySelectorAll(".seg").forEach((seg) => {
    const name = seg.dataset.name;
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.value === state.prefs[name]));
  });
}

function renderPresets() {
  const list = PRESETS[state.prefs.unit];
  $("#presets").innerHTML = list
    .map((v) => `<button type="button" class="preset ${v === state.distance ? "on" : ""}" data-v="${v}">${PRESET_NAMES[v] || `${v}${state.prefs.unit === "mi" ? " mi" : "k"}`}</button>`)
    .join("");
  $("#bibUnit").textContent = state.prefs.unit === "mi" ? "mi" : "km";
}

function sizeBib() {
  const el = $("#distanceInput");
  el.style.width = `${Math.max(1, String(el.value).length) * 0.56 + 0.1}em`;
}

function setDistance(v) {
  v = Math.round(Math.min(state.prefs.unit === "mi" ? 31 : 50, Math.max(1, v)) * 10) / 10;
  state.distance = v;
  $("#distanceInput").value = v;
  sizeBib();
  store.set("runloop.distance", v);
  renderPresets();
}

document.querySelectorAll(".seg").forEach((seg) => {
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const name = seg.dataset.name;
    if (name === "unit" && state.prefs.unit !== b.dataset.value) {
      // Convert so 5 km becomes 3.1 mi rather than 5 mi.
      const m = state.distance * unitM();
      state.prefs.unit = b.dataset.value;
      setDistance(m / unitM());
    }
    state.prefs[name] = b.dataset.value;
    store.set("runloop.prefs", state.prefs);
    syncSegs();
    if (name === "unit") renderPresets();
  });
});

$("#presets").addEventListener("click", (e) => {
  const b = e.target.closest(".preset");
  if (b) setDistance(+b.dataset.v);
});
document.querySelectorAll(".step").forEach((b) =>
  b.addEventListener("click", () => setDistance(state.distance + 0.5 * +b.dataset.step))
);
$("#distanceInput").addEventListener("input", (e) => {
  const v = parseFloat(e.target.value);
  sizeBib();
  if (v > 0) { state.distance = v; store.set("runloop.distance", v); renderPresets(); }
});
$("#distanceInput").addEventListener("blur", () => setDistance(state.distance));

$("#locateBtn").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Location isn't available in this browser.");
  toast("Finding you…");
  navigator.geolocation.getCurrentPosition(
    (p) => { setStart([p.coords.longitude, p.coords.latitude], { label: "your location" }); toast("Start set to your location."); },
    (err) => toast(err.code === 1 ? "Location is blocked. Allow it in your browser settings, or tap the map." : "Couldn't get your location. Tap the map instead."),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

$("#searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#searchInput");
  const text = input.value.trim();
  if (!text) return;
  try {
    const c = map.getCenter();
    const q = new URLSearchParams({ text, size: "1", "focus.point.lon": c.lng.toFixed(4), "focus.point.lat": c.lat.toFixed(4) });
    const j = await ors(`/pelias/v1/search?${q}`);
    const f = j.features?.[0];
    if (!f) return toast(`No place found for "${text}".`);
    setStart(f.geometry.coordinates.slice(0, 2), { label: f.properties.label });
    input.blur();
    if (state.view !== "plan") showView("plan");
  } catch (err) { toast(err.message); }
});

async function runFind() {
  if (state.busy) return;
  if (!state.apiKey) { openSettings(); return toast("Add your OpenRouteService API key first."); }
  state.busy = true;
  const btn = $("#findBtn"), label = $("#findLabel"), again = $("#againBtn");
  btn.disabled = true; again.disabled = true;
  btn.classList.add("busy");
  btn.style.setProperty("--p", "8%");
  label.textContent = "Finding routes…";
  if (state.view === "results") again.textContent = "Finding…";
  try {
    state.routes = await findRoutes((done, total) => btn.style.setProperty("--p", `${Math.round((done / total) * 100)}%`));
    state.routes.forEach((r, k) => (r.key = `${Date.now()}-${k}`));
    state.selected = 0;
    showView("results");
    renderResults();
    $("#results").scrollLeft = 0;
    drawRoutes();
    if (state.routes.length < 3) toast(`Found ${state.routes.length} different route${state.routes.length > 1 ? "s" : ""}. Tap New options for more.`);
  } catch (err) {
    toast(err.message || "Something went wrong. Try again.", 5000);
  } finally {
    state.busy = false;
    btn.disabled = false; again.disabled = false;
    btn.classList.remove("busy");
    label.textContent = "Find routes";
    again.textContent = "New options";
  }
}

$("#planForm").addEventListener("submit", (e) => { e.preventDefault(); runFind(); });
$("#againBtn").addEventListener("click", runFind);
$("#editBtn").addEventListener("click", () => showView("plan"));

$("#results").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]");
  if (act) {
    const i = +act.dataset.i, r = state.routes[i];
    if (act.dataset.act === "garmin") sendToGarmin(r, routeName(r, i));
    if (act.dataset.act === "gpx") download(gpxFile(r, routeName(r, i)));
    if (act.dataset.act === "save") saveRoute(r, i);
    return;
  }
  const card = e.target.closest(".card");
  if (card) selectRoute(+card.dataset.i, { scrollCard: true });
});

/* ---------- saved view ---------- */
let prevView = "plan";
$("#savedBtn").addEventListener("click", () => {
  if (state.view === "saved") return $("#savedBack").click();
  prevView = state.view;
  renderSaved();
  showView("saved");
  if (state.saved.length) showSaved(0);
});
$("#savedBack").addEventListener("click", () => {
  showView(prevView);
  if (prevView === "results") drawRoutes(); else clearRoutes();
});

function showSaved(i) {
  const r = state.saved[i];
  if (!r) return;
  clearRoutes();
  const lls = r.coords.map((c) => [c[1], c[0]]);
  routeLayers.push(L.polyline(lls, { color: "#fff", weight: 10, opacity: 0.9 }).addTo(map));
  const line = L.polyline(lls, { color: "#0e1330", weight: 6 }).addTo(map);
  routeLayers.push(line);
  map.fitBounds(line.getBounds(), mapPadding());
}

$("#savedList").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]");
  const card = e.target.closest(".card");
  if (!card) return;
  const i = +card.dataset.i, r = state.saved[i];
  if (act?.dataset.act === "garmin") return sendToGarmin(r, r.name);
  if (act?.dataset.act === "gpx") return download(gpxFile(r, r.name));
  if (act?.dataset.act === "delete") {
    state.saved.splice(i, 1);
    store.set("runloop.saved", state.saved);
    clearRoutes();
    renderSaved();
    return toast("Route deleted.");
  }
  showSaved(i);
});

/* ---------- settings ---------- */
const dlg = $("#settingsDialog");
function openSettings() {
  $("#apiKeyInput").value = state.apiKey;
  dlg.showModal();
}
$("#settingsBtn").addEventListener("click", openSettings);
dlg.addEventListener("close", () => {
  if (dlg.returnValue !== "save") return;
  state.apiKey = $("#apiKeyInput").value.trim();
  store.set("runloop.apiKey", state.apiKey);
  if (state.apiKey && state.apiKey.length < 40) toast("Saved, but that looks shorter than an OpenRouteService key. Copy the whole key from your dashboard.", 6000);
  else toast(state.apiKey ? "API key saved on this device." : "API key removed.");
});

/* ---------- init ---------- */
syncSegs();
setDistance(state.distance);
if (state.start) setStart(state.start, { label: "your last start point" });
if (!state.apiKey) setTimeout(openSettings, 400);

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
