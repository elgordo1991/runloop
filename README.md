# RunLoop

Tell it how far you want to run and where you're starting, and it gives you up to three safe route options to choose from. Send the one you like to your Garmin watch.

**Live app:** https://elgordo1991.github.io/runloop/

## Features

- **Start point:** your location, a searched place, or a tap on the map. Drag the pin to adjust it.
- **Distance:** race-bib style picker with −/+ steps of 0.5 and one-tap presets (5k, 10k, 15k, Half, or 3, 5, 10 miles and Half). km or miles.
- **Shape:** loop or out-and-back.
- **Terrain:** any, road or trail. **Hills:** any, flat, rolling or hilly.
- **Results:** up to three distinct routes as swipeable cards. Swiping changes which route is highlighted on the map. Each card shows:
  - distance, and how far it is from your target
  - total climb, steepest section (over 100 m) and the share on paths
  - elevation profile
  - paved vs trail split, or a note when surface data is missing
  - a warning when part of the route is on main roads
- **Send to Garmin:** shares a GPX file to Garmin Connect, or downloads it.
- **Saved routes:** keep favourites on the device and send them again later.
- **Home screen:** install it like an app on iPhone or Android.

## Safety

Routing uses OpenRouteService's walking and hiking profiles on OpenStreetMap data, so motorways and other roads closed to pedestrians are never used. Ferries and fords are avoided, quiet streets and green space are preferred, and routes that run along main roads are ranked lower and flagged. There is no street-lighting filter because OpenRouteService doesn't provide lighting data. Map data isn't perfect, so use your judgement on the day.

## Setup

1. Get a free API key from your [HeiGIT account](https://account.heigit.org/). OpenRouteService is run by HeiGIT.
2. Open the app, tap the settings cog, paste the **whole** key (it starts with `eyJ`) and tap **Save key**.

The key is stored only in your browser (`localStorage`). **Never commit it to this repo.** The repo is public.

## Getting a route onto your Garmin

1. Tap **Send to Garmin** on a route and choose **Garmin Connect** in the share sheet.
2. In Garmin Connect, open the course, tap **⋯ → Send to Device**.
3. On the watch, start a run, then go to **Navigation → Courses**.

If the share sheet doesn't offer Garmin Connect, tap **GPX** to download the file, then import it at connect.garmin.com → Training & Planning → Courses → Import.

## Hosting

The app is served by GitHub Pages from the `route-builder` branch (**Settings → Pages**, root folder). After merging into `main`, switch Pages to `main`.

To install it on a phone, open the live URL, then use Safari **Share → Add to Home Screen** or Chrome **⋮ → Add to Home screen**.

## Development

No build step. Serve the folder over HTTP, for example with `python3 -m http.server 8000`, then open http://localhost:8000.

- **Tests:** `npm test` runs the route-stats, scoring and GPX tests in `test/lib.test.mjs`.
- **Cache busting:** asset URLs carry `?v=N` so GitHub's CDN and the service worker don't serve stale files. When you change any file, bump `N` in `index.html`, in the `lib.js` import at the top of `app.js`, and in `sw.js` (including the cache name).
- **API:** OpenRouteService moved from `api.openrouteservice.org` (switched off Nov 2026) to `api.heigit.org`. The app uses:
  - Directions: `https://api.heigit.org/openrouteservice/v2/directions/{profile}/geojson`
  - Place search: `https://api.heigit.org/pelias/v1/search`
- **Map tiles:** standard OpenStreetMap tiles, toned down with a CSS filter so routes stand out.

### Files

- `index.html`, `styles.css`: layout and design
- `app.js`: map, routing calls, route generation and UI
- `lib.js`: pure helpers (geometry, elevation stats, scoring, GPX), no DOM
- `sw.js`, `manifest.webmanifest`, `icons/`: home-screen app support

## Known issues

- **Loop distances in rural areas.** OpenRouteService round trips often overshoot, and where there are few paths there are few options. The app learns the overshoot and retries, but results can still be off target. The planned fix is waypoint loops: route through 3–4 points on a circle around the start, resizing the circle until the distance fits.

## Roadmap

1. **Route builder** (this version)
2. **Training plan:** easy, long, interval, tempo and hill sessions, with routes matched to each session type
3. **Adaptive plan:** pull completed runs from the Garmin Personal API so the plan adjusts to what you actually ran
4. **Workouts on the watch:** Garmin's Training and Courses APIs are business-only, so this would need a Connect IQ watch app

Strava needs nothing from this app: Garmin Connect already syncs runs there automatically.
