# RunLoop

Running loop planner. Tell it a distance and a start point, and it gives you three safe route options with distance, climb, steepest gradient and surface breakdown. Send any route to your Garmin watch as a GPX course.

## Features

- Start from your location, a searched place, or a tap on the map (drag the pin to adjust)
- Distance in km or miles
- Loop or out-and-back
- Terrain preference: any, road, or trail
- Hill preference: any, flat, rolling, or hilly
- Three distinct options, ranked by distance accuracy (aim ±5%), main-road exposure, terrain and hills
- Elevation profile, total climb, steepest section (over 100 m), paved vs unpaved split
- Warning when a route uses main roads
- **Send to Garmin**: shares a GPX file to Garmin Connect (or downloads it)
- Save favourite routes on the device

## Safety

Routing uses OpenRouteService's walking/hiking profiles on OpenStreetMap data, so motorways and other roads closed to pedestrians are never used. Ferries and fords are avoided, quiet streets and green space are preferred, and routes that run along main roads are ranked lower and flagged. Map data isn't perfect, so use your judgement on the day.

## Setup

1. Get a free API key at [openrouteservice.org](https://openrouteservice.org/dev/#/signup).
2. Open the app, tap the settings cog and paste the key. It's stored only in your browser (`localStorage`). **Never commit the key to this repo.**

## Hosting on GitHub Pages

1. Repo **Settings → Pages**.
2. Source: **Deploy from a branch**, branch `main`, folder `/ (root)`.
3. Open `https://elgordo1991.github.io/runloop/` on your phone.
4. Add it to your home screen: Safari **Share → Add to Home Screen**, or Chrome **⋮ → Add to Home screen**.

## Getting a route onto your Garmin

1. Tap **Send to Garmin** on a route and choose **Garmin Connect** in the share sheet.
2. In Garmin Connect, open the course, tap **⋯ → Send to Device**.
3. On the watch: start a Run, then **Navigation → Courses**.

If the share sheet doesn't offer Garmin Connect, use **GPX** to download the file and import it at connect.garmin.com → Training & Planning → Courses → Import.

## Run locally

No build step. Serve the folder over HTTP, for example `python3 -m http.server 8000`, then open http://localhost:8000.

## Files

- `index.html`, `styles.css`: layout
- `app.js`: map, OpenRouteService calls, UI
- `lib.js`: pure helpers (route stats, scoring, GPX), tested by `test/lib.test.mjs` (`node --test`)
- `sw.js`, `manifest.webmanifest`, `icons/`: home-screen app support

## Roadmap

1. Route builder (this)
2. Training plan engine: easy, long, interval, tempo and hill sessions, with routes matched to each session
3. Pull completed runs from the Garmin Personal API so the plan adapts
4. Get workouts onto the watch (Garmin watch app)
