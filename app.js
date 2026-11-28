import {
  KM, MILE, destinationPoint, elevationStats, summariseExtras, hillCategory, scoreRoute,
  pickDistinct, formatDistance, formatElevation, buildGpx,
} from "./lib.js";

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
};

const COLORS = ["#ea580c", "#2563eb", "#16a34a"];
const LETTERS = ["A", "B", "C"];
const $ = (s) => document.querySelector(s);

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
L.control.zoom({ position: "topright" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Routes © <a href="https://openrouteservice.org">openrouteservice</a>',
}).addTo(map);

const startIcon = L.divIcon({ className: "", html: '<div class="start-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
let startMarker = null;
let routeLayers = [];

function setStart(lngLat, { pan = true, label } = {}) {
  state.start = lngLat;
  store.set("runloop.start", lngLat);
  const ll = [lngLat[1], lngLat[0]];
  if (!startMarker) {
    startMarker = L.marker(ll, { icon: startIcon, draggable: true }).addTo(map);
    startMarker.on("dragend", () => {
      const p = startMarker.getLatLng();
      setStart([p.lng, p.lat], { pan: false });
    });
  } else startMarker.setLatLng(ll);
  if (pan) map.setView(ll, Math.max(map.getZoom(), 14));
  const hint = $("#startHint");
  hint.textContent = label ? `Start: ${label}` : "Start set — drag the pin or tap the map to move it.";
  hint.classList.add("set");
}

map.on("click", (e) => {
  if (state.busy) return;
  setStart([e.latlng.lng, e.latlng.lat], { pan: false });
});

function clearRoutes() {
  routeLayers.forEach((l) => l.remove());
  routeLayers = [];
}

function drawRoutes() {
  clearRoutes();
  state.routes.forEach((r, i) => {
    const sel = i === state.selected;
    const line = L.polyline(r.coords.map((c) => [c[1], c[0]]), {
      color: COLORS[i], weight: sel ? 6 : 4, opacity: sel ? 0.95 : 0.45,
    }).addTo(map);
    line.on("click", (ev) => { L.DomEvent.stop(ev); selectRoute(i); });
    routeLayers.push(line);
  });
  const sel = routeLayers[state.selected];
  if (sel) { sel.bringToFront(); map.fitBounds(sel.getBounds(), { padding: [24, 24] }); }
}

/* ---------- OpenRouteService ---------- */
class OrsError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

async function ors(path, body) {
  if (!state.apiKey) throw new OrsError(0, "Add your OpenRouteService API key in Settings first.");
  const res = await fetch(`https://api.openrouteservice.org${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: state.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json, application/geo+json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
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

function profileFor(prefs) {
  return prefs.terrain === "trail" ? "foot-hiking" : "foot-walking";
}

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
    return await ors(`/v2/directions/${profileFor(prefs)}/geojson`, body);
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

async function loopCandidate(prefs, target, seed, points) {
  let length = target, best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = featureToRoute(await directions(prefs, [state.start], { length: Math.round(length), points, seed }));
    if (!best || Math.abs(r.distance - target) < Math.abs(best.distance - target)) best = r;
    if (Math.abs(r.distance - target) / target <= 0.03) break;
    const ratio = Math.min(1.6, Math.max(0.6, target / Math.max(1, r.distance)));
    length *= ratio;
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

async function findRoutes() {
  const prefs = state.prefs;
  const unitM = prefs.unit === "mi" ? MILE : KM;
  const target = state.distance * unitM;
  if (!state.start) throw new OrsError(0, "Set a start point first: use your location, search, or tap the map.");
  if (!(target >= 1000 && target <= 50000)) throw new OrsError(0, `Pick a distance between ${prefs.unit === "mi" ? "0.7 and 31 mi" : "1 and 50 km"}.`);

  const base = Math.floor(Math.random() * 10000);
  const offset = Math.random() * 360;
  const tasks = Array.from({ length: 5 }, (_, k) =>
    prefs.shape === "loop"
      ? () => loopCandidate(prefs, target, base + k * 17, 3 + (k % 3))
      : () => outBackCandidate(prefs, target, (offset + k * 72) % 360)
  );

  const progress = $("#progress");
  progress.hidden = false;
  progress.textContent = "Finding routes…";
  const { results, errors } = await runPool(tasks, 2, (done, total) => {
    progress.textContent = `Finding routes… ${done}/${total}`;
  });
  progress.hidden = true;

  if (!results.length) {
    const e = errors[0];
    if (e && notRoutable(e)) throw new OrsError(404, "Couldn't find paths near that start point. Try moving the pin onto a road or path.");
    throw e || new OrsError(0, "No routes found.");
  }
  return pickDistinct(results, 3);
}

/* ---------- rendering ---------- */
const pct = (x) => `${Math.round(x * 100)}%`;

function routeName(r, i) {
  const shape = r.kind === "loop" ? "loop" : "out & back";
  return `RunLoop ${formatDistance(r.distance, state.prefs.unit)} ${shape}${i != null ? ` ${LETTERS[i]}` : ""}`;
}

function cardHtml(r, i, { saved = false } = {}) {
  const unit = saved ? r.unit : state.prefs.unit;
  const target = saved ? null : state.distance * (unit === "mi" ? MILE : KM);
  const offBy = target ? (r.distance - target) / target : 0;
  const offTxt = target && Math.abs(offBy) > 0.02 ? `<span class="off">${offBy > 0 ? "+" : ""}${Math.round(offBy * 100)}%</span>` : "";
  const s = r.extras.surface;
  const busy = r.extras.way.busyRoad;
  const color = saved ? "#0f172a" : COLORS[i];
  const title = saved ? r.name : `Route ${LETTERS[i]}`;
  return `
  <article class="card ${!saved && i === state.selected ? "selected" : ""}" style="--c:${color}" data-i="${i}">
    <div class="card-head">
      <span class="swatch"></span>
      <span class="card-title">${title}</span>
      <span class="pill">${r.hill}</span>
      <span class="card-dist">${formatDistance(r.distance, unit)}${offTxt}</span>
    </div>
    <div class="stats">
      <div class="stat"><b>${formatElevation(r.elevation.ascent, unit)}</b><small>Total climb</small></div>
      <div class="stat"><b>${r.elevation.maxGrade}%</b><small>Steepest</small></div>
      <div class="stat"><b>${pct(r.extras.way.path)}</b><small>Paths &amp; tracks</small></div>
    </div>
    <div class="surface" title="Surface">
      <i class="paved" style="width:${s.paved * 100}%"></i><i class="unpaved" style="width:${s.unpaved * 100}%"></i>
    </div>
    <div class="surface-legend"><span>■ Paved ${pct(s.paved)}</span><span style="color:#a16207">■ Trail/unpaved ${pct(s.unpaved)}</span>${s.unknown > 0.05 ? `<span>Unknown ${pct(s.unknown)}</span>` : ""}</div>
    ${busy > 0.05 ? `<div class="warn">About ${pct(busy)} is on main roads. Check for pavements before you go.</div>` : ""}
    ${(saved || i === state.selected) ? `<canvas class="elev" data-i="${i}"></canvas>` : ""}
    <div class="actions">
      <button class="garmin" data-act="garmin" data-i="${i}">Send to Garmin</button>
      <button data-act="gpx" data-i="${i}">GPX</button>
      ${saved ? `<button data-act="delete" data-i="${i}">Delete</button>` : `<button data-act="save" data-i="${i}">Save</button>`}
    </div>
  </article>`;
}

function drawElevation(canvas, r, unit) {
  const prof = r.elevation.profile;
  if (!prof?.length) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const maxD = prof[prof.length - 1][0] || 1;
  let lo = r.elevation.minEle, hi = r.elevation.maxEle;
  if (hi - lo < 20) { const mid = (hi + lo) / 2; lo = mid - 10; hi = mid + 10; }
  const padL = 34, padB = 14, padT = 6;
  const x = (d) => padL + (d / maxD) * (w - padL - 4);
  const y = (e) => padT + (1 - (e - lo) / (hi - lo)) * (h - padT - padB);
  ctx.beginPath();
  ctx.moveTo(x(0), h - padB);
  prof.forEach(([d, e]) => ctx.lineTo(x(d), y(e)));
  ctx.lineTo(x(maxD), h - padB);
  ctx.closePath();
  ctx.fillStyle = "rgba(234, 88, 12, 0.15)";
  ctx.fill();
  ctx.beginPath();
  prof.forEach(([d, e], k) => (k ? ctx.lineTo(x(d), y(e)) : ctx.moveTo(x(d), y(e))));
  ctx.strokeStyle = "#ea580c";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#64748b";
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillText(formatElevation(hi, unit), 0, padT + 8);
  ctx.fillText(formatElevation(lo, unit), 0, h - padB);
  ctx.fillText("0", padL, h - 2);
  const end = formatDistance(maxD, unit);
  ctx.fillText(end, w - ctx.measureText(end).width - 2, h - 2);
}

function renderResults() {
  const el = $("#results");
  if (!state.routes.length) { el.innerHTML = ""; return; }
  el.innerHTML = state.routes.map((r, i) => cardHtml(r, i)).join("");
  el.querySelectorAll("canvas.elev").forEach((c) => drawElevation(c, state.routes[+c.dataset.i], state.prefs.unit));
}

function renderSaved() {
  const el = $("#savedList");
  if (!state.saved.length) { el.innerHTML = `<p class="empty">No saved routes yet. Tap “Save” on a route to keep it here.</p>`; return; }
  el.innerHTML = state.saved.map((r, i) => cardHtml(r, i, { saved: true })).join("");
  el.querySelectorAll("canvas.elev").forEach((c) => { const r = state.saved[+c.dataset.i]; drawElevation(c, r, r.unit); });
}

function selectRoute(i) {
  state.selected = i;
  drawRoutes();
  renderResults();
}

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
        toast("In Garmin Connect: open the course, tap ⋯ then Send to Device.", 5000);
      } catch (e) {
        if (e.name !== "AbortError") { download(file); toast("Sharing failed, so the GPX was downloaded instead."); }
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
  const entry = { ...compact(r), id: Date.now(), name: routeName(r), unit: state.prefs.unit, savedAt: new Date().toISOString() };
  state.saved.unshift(entry);
  if (!store.set("runloop.saved", state.saved)) { state.saved.shift(); toast("Couldn't save: storage is full or unavailable."); return; }
  renderSaved();
  toast(`Saved Route ${LETTERS[i]}.`);
}

/* ---------- UI wiring ---------- */
function syncSegs() {
  document.querySelectorAll(".seg").forEach((seg) => {
    const name = seg.dataset.name;
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.value === state.prefs[name]));
  });
}

document.querySelectorAll(".seg").forEach((seg) => {
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const name = seg.dataset.name;
    if (name === "unit" && state.prefs.unit !== b.dataset.value) {
      // Convert the typed distance so 5 km becomes 3.1 mi rather than 5 mi.
      const m = state.distance * (state.prefs.unit === "mi" ? MILE : KM);
      state.distance = Math.round((m / (b.dataset.value === "mi" ? MILE : KM)) * 10) / 10;
      $("#distanceInput").value = state.distance;
      store.set("runloop.distance", state.distance);
    }
    state.prefs[name] = b.dataset.value;
    store.set("runloop.prefs", state.prefs);
    syncSegs();
    if (name === "unit") { renderResults(); renderSaved(); }
  });
});

$("#distanceInput").value = state.distance;
$("#distanceInput").addEventListener("input", (e) => {
  const v = parseFloat(e.target.value);
  if (v > 0) { state.distance = v; store.set("runloop.distance", v); }
});

document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => { x.classList.toggle("active", x === t); x.setAttribute("aria-selected", x === t); });
  $("#tab-plan").hidden = t.dataset.tab !== "plan";
  $("#tab-saved").hidden = t.dataset.tab !== "saved";
  if (t.dataset.tab === "saved") renderSaved();
}));

$("#locateBtn").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Location isn't available in this browser.");
  toast("Finding you…");
  navigator.geolocation.getCurrentPosition(
    (p) => { setStart([p.coords.longitude, p.coords.latitude], { label: "your location" }); toast("Start set to your location."); },
    (err) => toast(err.code === 1 ? "Location permission was denied." : "Couldn't get your location."),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

$("#searchInput").addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const text = e.target.value.trim();
  if (!text) return;
  try {
    const c = map.getCenter();
    const q = new URLSearchParams({ text, size: "1", "focus.point.lon": c.lng.toFixed(4), "focus.point.lat": c.lat.toFixed(4) });
    const j = await ors(`/geocode/search?${q}`);
    const f = j.features?.[0];
    if (!f) return toast("No match for that place.");
    setStart(f.geometry.coordinates.slice(0, 2), { label: f.properties.label });
    e.target.blur();
  } catch (err) { toast(err.message); }
});

$("#planForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (state.busy) return;
  if (!state.apiKey) { openSettings(); return toast("Add your OpenRouteService API key first."); }
  state.busy = true;
  const btn = $("#findBtn");
  btn.disabled = true;
  try {
    state.routes = await findRoutes();
    state.selected = 0;
    drawRoutes();
    renderResults();
    $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
    if (state.routes.length < 3) toast(`Found ${state.routes.length} distinct route${state.routes.length > 1 ? "s" : ""}. Try again for more variety.`);
  } catch (err) {
    toast(err.message || "Something went wrong.", 5000);
  } finally {
    state.busy = false;
    btn.disabled = false;
    $("#progress").hidden = true;
  }
});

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
  if (card && +card.dataset.i !== state.selected) selectRoute(+card.dataset.i);
});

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
    return renderSaved();
  }
  // Tap a saved card to show it on the map.
  clearRoutes();
  const line = L.polyline(r.coords.map((c) => [c[1], c[0]]), { color: "#0f172a", weight: 6 }).addTo(map);
  routeLayers.push(line);
  map.fitBounds(line.getBounds(), { padding: [24, 24] });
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
  toast(state.apiKey ? "API key saved on this device." : "API key removed.");
});

/* ---------- init ---------- */
syncSegs();
renderSaved();
if (state.start) setStart(state.start, { label: "last used start" });
if (!state.apiKey) setTimeout(openSettings, 400);

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
