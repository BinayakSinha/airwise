# AirWise

Live world air-quality map that helps families get through smog. It has:

- a pollution gradient over a real street map
- advice based on how bad the air is and on health conditions (asthma, COPD, heart disease, pregnancy, children, 65+, allergies)
- My places: Home is set from your location, and every saved place shows its live index
- tap a place to get the route with the cleanest air from where you are, the best time to leave, and precautions for the trip
- an optional Gemini "plan my day"

## Run locally

Needs Python 3.10+ and nothing else.

```bash
python3 server.py
```

Open http://localhost:8765. To turn on Gemini for every visitor without them pasting a key:

```bash
GEMINI_API_KEY=your-key python3 server.py
```

## Deploy to Cloud Run

```bash
gcloud run deploy airwise --source . --region asia-south1 --allow-unauthenticated \
  --set-env-vars GEMINI_API_KEY=your-key
```

For a real deployment, store the key in Secret Manager and use `--set-secrets GEMINI_API_KEY=gemini-key:latest`.

## How the server helps

`server.py` uses only the Python standard library.

| Route | What it does |
|---|---|
| `/api/aq` | Proxy for the Open-Meteo air-quality API, same query format. Each location is cached for 15 minutes and shared by all visitors. Duplicate in-flight requests are merged. The server keeps its own upstream budget (`AQ_BUDGET_PER_MIN`, default 400 locations a minute). If upstream rate-limits or fails, it serves data up to 3 hours old. |
| `/api/plan` | Calls Gemini with the server's key, so the key never reaches the browser. Limited to 10 plans per IP per 10 minutes. |
| `/api/config` | Tells the page whether server-side Gemini is on. If it isn't, the page shows a key box instead. |
| `/healthz` | Health check. |

Environment variables: `PORT`, `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`), `AQ_BUDGET_PER_MIN`.

Data comes from Open-Meteo / Copernicus CAMS. It's modelled at about 10–40 km resolution. Routes come from routing.openstreetmap.de. Basemaps are from Esri. This is general guidance, not medical advice.
