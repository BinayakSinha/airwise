#!/usr/bin/env python3
"""AirWise server — standard library only.

  /                 the web app (index.html, places.js)
  /api/aq           cached proxy for the Open-Meteo air-quality API (same query format)
  /api/plan         Gemini "plan my day" using the server's GEMINI_API_KEY
  /api/config       tells the page whether server-side Gemini is available
  /healthz          health check

Why a proxy: the free Open-Meteo API is rate limited per IP. Every visitor's map asks for
hundreds of points, so we cache each location for 15 minutes, share it across all visitors,
merge duplicate in-flight requests, keep our own per-minute budget, and fall back to slightly
older data instead of failing.
"""
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8765"))
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
UPSTREAM = "https://air-quality-api.open-meteo.com/v1/air-quality"
USER_AGENT = "AirWise/1.0 (PromptWars demo)"

FRESH_S = 15 * 60          # serve from cache without asking upstream
STALE_S = 3 * 60 * 60      # if upstream is failing, data this old is still better than nothing
BUDGET_PER_MIN = int(os.environ.get("AQ_BUDGET_PER_MIN", "400"))  # locations/min we allow ourselves upstream
MAX_POINTS = 200
ALLOWED_PARAMS = ("current", "hourly", "forecast_days", "timezone", "domains")

STATIC = {"/": "index.html", "/index.html": "index.html", "/places.js": "places.js"}
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8"}

lock = threading.Lock()
cache = {}        # key -> (fetched_at, response_object)
inflight = {}     # key -> threading.Event, set when that location's fetch finishes
budget = deque()  # (time, n_locations) sent upstream in the last minute
plan_hits = {}    # ip -> deque of timestamps


class RateLimited(Exception):
    pass


def take_budget(n, max_wait=15):
    """Wait until sending n more locations upstream keeps us under BUDGET_PER_MIN."""
    deadline = time.time() + max_wait
    while True:
        with lock:
            now = time.time()
            while budget and now - budget[0][0] > 60:
                budget.popleft()
            used = sum(c for _, c in budget)
            if used + n <= BUDGET_PER_MIN or not budget:
                budget.append((now, n))
                return
            wait = 60 - (now - budget[0][0]) + 0.05
        if time.time() + wait > deadline:
            raise RateLimited()
        time.sleep(min(wait, 1.0))


def fetch_upstream(params, pts):
    q = dict(params)
    q["latitude"] = ",".join(f"{lat:.3f}" for lat, _ in pts)
    q["longitude"] = ",".join(f"{lng:.3f}" for _, lng in pts)
    url = UPSTREAM + "?" + urllib.parse.urlencode(q, safe=",")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                data = json.load(r)
            return data if isinstance(data, list) else [data]
        except urllib.error.HTTPError as e:
            if e.code == 429 and attempt < 2:
                time.sleep(4 * (attempt + 1))
                continue
            if e.code == 429:
                raise RateLimited()
            raise


def prune_cache():
    if len(cache) < 50000:
        return
    cutoff = time.time() - STALE_S
    for k in [k for k, (t, _) in cache.items() if t < cutoff]:
        del cache[k]


def air_quality(query):
    """Returns (status, body). Same response shape as Open-Meteo: object for one point, list for many."""
    qs = urllib.parse.parse_qs(query)
    try:
        lats = [float(x) for x in qs["latitude"][0].split(",")]
        lngs = [float(x) for x in qs["longitude"][0].split(",")]
    except (KeyError, ValueError):
        return 400, {"error": "latitude and longitude are required"}
    if len(lats) != len(lngs) or not 0 < len(lats) <= MAX_POINTS:
        return 400, {"error": f"send 1–{MAX_POINTS} matching coordinates"}
    if any(abs(a) > 90 for a in lats) or any(abs(b) > 180 for b in lngs):
        return 400, {"error": "coordinates out of range"}

    params = {k: qs[k][0] for k in ALLOWED_PARAMS if k in qs}
    pkey = urllib.parse.urlencode(sorted(params.items()))
    pts = [(round(a, 3), round(b, 3)) for a, b in zip(lats, lngs)]
    keys = [f"{pkey}|{a:.3f},{b:.3f}" for a, b in pts]
    n, now = len(pts), time.time()
    results = [None] * n

    to_fetch, waits = [], []
    with lock:
        for i, k in enumerate(keys):
            hit = cache.get(k)
            if hit and now - hit[0] < FRESH_S:
                results[i] = hit[1]
            elif k in inflight:   # another request (or a duplicate point in this one) is fetching it
                waits.append(i)
            else:
                inflight[k] = threading.Event()
                to_fetch.append(i)

    try:
        for s in range(0, len(to_fetch), 100):
            chunk = to_fetch[s:s + 100]
            take_budget(len(chunk))
            data = fetch_upstream(params, [pts[i] for i in chunk])
            with lock:
                t = time.time()
                for i, d in zip(chunk, data):
                    cache[keys[i]] = (t, d)
                    results[i] = d
                prune_cache()
    except Exception as e:  # noqa: BLE001 — fall back to stale data below
        print(f"upstream: {type(e).__name__}: {e}", flush=True)
    finally:
        with lock:
            for i in to_fetch:
                ev = inflight.pop(keys[i], None)
                if ev:
                    ev.set()

    for i in waits:
        ev = inflight.get(keys[i])
        if ev:
            ev.wait(30)

    with lock:
        for i, k in enumerate(keys):
            if results[i] is None:
                hit = cache.get(k)
                if hit and time.time() - hit[0] < STALE_S:
                    results[i] = hit[1]

    if any(r is None for r in results):
        # 429 tells the page to back off and retry; it keeps showing estimates meanwhile
        return 429, {"error": "Air data is busy. Try again shortly."}
    return 200, results[0] if n == 1 else results


def gemini_plan(prompt, ip):
    if not GEMINI_KEY:
        return 503, {"error": "Gemini is not configured on this server"}
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 6000:
        return 400, {"error": "prompt must be 1–6000 characters"}
    with lock:
        hits = plan_hits.setdefault(ip, deque())
        now = time.time()
        while hits and now - hits[0] > 600:
            hits.popleft()
        if len(hits) >= 10:
            return 429, {"error": "Too many plans requested. Try again in a few minutes."}
        hits.append(now)
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    body = json.dumps({"contents": [{"parts": [{"text": prompt}]}]}).encode()
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e).get("error", {}).get("message", "")
        except Exception:  # noqa: BLE001
            msg = ""
        return 502, {"error": msg or f"Gemini request failed ({e.code})"}
    except Exception:  # noqa: BLE001
        return 502, {"error": "Could not reach Gemini"}
    parts = (d.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    return 200, {"text": "".join(p.get("text", "") for p in parts) or "No answer."}


class Handler(BaseHTTPRequestHandler):
    server_version = "AirWise"

    def send_json(self, status, obj, cache_s=0):
        data = json.dumps(obj, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", f"public, max-age={cache_s}" if cache_s and status == 200 else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def client_ip(self):
        fwd = self.headers.get("X-Forwarded-For", "")
        return fwd.split(",")[0].strip() or self.client_address[0]

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if path == "/api/aq":
            status, body = air_quality(query)
            return self.send_json(status, body, cache_s=300)
        if path == "/api/config":
            return self.send_json(200, {"gemini": bool(GEMINI_KEY)})
        if path == "/healthz":
            return self.send_json(200, {"ok": True, "cached_points": len(cache)})
        name = STATIC.get(path)
        if not name:
            return self.send_json(404, {"error": "not found"})
        with open(os.path.join(ROOT, name), "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", TYPES[os.path.splitext(name)[1]])
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path != "/api/plan":
            return self.send_json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        if length > 20000:
            return self.send_json(413, {"error": "request too large"})
        try:
            prompt = json.loads(self.rfile.read(length) or b"{}").get("prompt")
        except (ValueError, AttributeError):
            return self.send_json(400, {"error": "invalid JSON"})
        status, body = gemini_plan(prompt, self.client_ip())
        self.send_json(status, body)

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/aq"):   # the map makes many small requests; keep logs readable
            super().log_message(fmt, *args)


if __name__ == "__main__":
    print(f"AirWise on http://localhost:{PORT}  (Gemini {'on' if GEMINI_KEY else 'off: set GEMINI_API_KEY'})", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
