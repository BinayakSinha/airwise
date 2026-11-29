// ===================== My places, home, and cleanest-air routes =====================
// Loaded after the main script; uses its globals (map, store, known, fetchPoints, estimate, BANDS, ...).

const PLACE_ICONS = { home: '🏠', work: '💼', school: '🎒', gym: '🏋️', shop: '🛒', other: '📌' };
const MODES = {
  walk:  { label: '🚶 Walk',  profile: 'routed-foot', vent: 2.5 },  // breathing rate vs. sitting
  cycle: { label: '🚲 Cycle', profile: 'routed-bike', vent: 4 },
  drive: { label: '🚗 Drive', profile: 'routed-car',  vent: 1 },
};
const ROUTER = 'https://routing.openstreetmap.de';

let places = store.get('aw.places', []);          // [{ id, name, icon, lat, lng }]
let mode = store.get('aw.mode', 'walk'); if (!MODES[mode]) mode = 'walk';
let placeAqi = {};                                  // id -> { aqi, pm }
let me = null, meMarker = null;                     // current location
const placeLayer = L.layerGroup().addTo(map);
// Routes get their own pane above road/label tiles (z 450) and outside the colour-blended overlay pane
map.createPane('routes'); map.getPane('routes').style.zIndex = 460;
const routeLayer = L.layerGroup().addTo(map);
let trip = null;                                    // active trip view state

const savePlaces = () => store.set('aw.places', places);
const homePlace = () => places.find(p => p.id === 'home');
const iconOf = p => PLACE_ICONS[p.icon] || PLACE_ICONS.other;
const badgeStyle = a => { const b = BANDS[bandOf(a)]; return `background:${b.color};color:${b.fg}`; };
function kmBetween(a, b) {
  const R = 6371, toR = Math.PI / 180, dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtMin = s => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const fmtKm = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;

// ---------- Current location ----------
function getMyLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location not available in this browser'));
    navigator.geolocation.getCurrentPosition(p => {
      me = { lat: p.coords.latitude, lng: p.coords.longitude };
      const icon = L.divIcon({ className: '', html: '<div class="you-dot"></div>', iconSize: [14, 14] });
      if (meMarker) meMarker.setLatLng([me.lat, me.lng]);
      else meMarker = L.marker([me.lat, me.lng], { icon, zIndexOffset: 1000 }).bindTooltip('You are here').addTo(map);
      resolve(me);
    }, () => reject(new Error('Location permission denied')), { timeout: 10000, maximumAge: 5 * 60e3 });
  });
}

// ---------- Places list ----------
async function refreshPlaceAqi() {
  renderPlaces();
  if (!places.length) return;
  try {
    const url = AQ_URL + '?current=us_aqi,pm2_5'
      + '&latitude=' + places.map(p => p.lat.toFixed(3)).join(',')
      + '&longitude=' + places.map(p => p.lng.toFixed(3)).join(',');
    const r = await fetch(url); if (!r.ok) throw 0;
    let d = await r.json(); if (!Array.isArray(d)) d = [d];
    places.forEach((p, i) => placeAqi[p.id] = { aqi: d[i]?.current?.us_aqi, pm: d[i]?.current?.pm2_5 });
  } catch {}
  renderPlaces();
}

function renderPlaces() {
  const el = document.getElementById('places');
  const sorted = [...places].sort((a, b) => (b.id === 'home') - (a.id === 'home'));
  let html = sorted.map(p => {
    const a = placeAqi[p.id]?.aqi;
    const sub = a == null ? 'loading…' : BANDS[bandOf(a)].name;
    return `<div class="place-row" data-id="${p.id}" title="Cleanest route to ${esc(p.name)}">
      <span class="pi">${iconOf(p)}</span>
      <span class="pn">${esc(p.name)}<small>${sub}</small></span>
      <span class="badge" style="${a == null ? 'background:#2a323d' : badgeStyle(a)}">${a == null ? '…' : Math.round(a)}</span>
      <button class="mini" data-act="info" title="Air quality and advice here">ℹ</button>
      ${p.id === 'home' ? '' : '<button class="mini" data-act="del" title="Remove">✕</button>'}
    </div>`;
  }).join('');
  if (!homePlace()) html = `<div class="place-row" data-act="sethome"><span class="pi">🏠</span>
      <span class="pn">Set your home<small>Allow location, or search a place and tap “Set as home”</small></span></div>` + html;
  html += `<div class="muted" style="font-size:12px">Add more: search or click the map, then tap <b>Save</b> on the location card.</div>`;
  el.innerHTML = html;

  placeLayer.clearLayers();
  places.forEach(p => {
    const a = placeAqi[p.id]?.aqi;
    L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: `<div class="place-pin">${iconOf(p)}</div>`, iconSize: [22, 22], iconAnchor: [11, 11] }) })
      .bindTooltip(`${esc(p.name)}${a != null ? ' · AQI ' + Math.round(a) : ''}`, { direction: 'top', offset: [0, -8] })
      .on('click', e => { L.DomEvent.stopPropagation(e); routeTo(p); })
      .addTo(placeLayer);
  });
}

document.getElementById('places').addEventListener('click', e => {
  const row = e.target.closest('[data-id],[data-act="sethome"]'); if (!row) return;
  if (row.dataset.act === 'sethome') return presetHome(true);
  const p = places.find(x => x.id === row.dataset.id); if (!p) return;
  const act = e.target.dataset.act;
  if (act === 'del') {
    if (!confirm(`Remove “${p.name}” from your places?`)) return;
    places = places.filter(x => x !== p); savePlaces(); refreshPlaceAqi(); return;
  }
  if (act === 'info') return showPlace(p);
  routeTo(p);
});

function renderModes() {
  const el = document.getElementById('modes');
  el.innerHTML = Object.entries(MODES).map(([k, m]) => `<span class="chip ${k === mode ? 'on' : ''}" data-mode="${k}">${m.label}</span>`).join('');
}
document.getElementById('modes').addEventListener('click', e => {
  const k = e.target.dataset.mode; if (!k) return;
  mode = k; store.set('aw.mode', k); renderModes();
  if (trip) routeTo(trip.to);
});

function showPlace(p) {
  clearTrip();
  map.setView([p.lat, p.lng], 12);
  selectPoint(p.lat, p.lng, p.name, p);
}

// Save controls on the location card (called from renderDetail)
function saveRowHtml() {
  if (!current) return '';
  if (current.saved) return `<div class="muted" style="margin-top:10px;font-size:12px">${iconOf(current.saved)} Saved as “${esc(current.saved.name)}”</div>`;
  return `<div class="save-row">
      <select id="save-icon">${Object.entries(PLACE_ICONS).filter(([k]) => k !== 'home').map(([k, i]) => `<option value="${k}">${i}</option>`).join('')}</select>
      <input id="save-name" type="text" placeholder="Name, e.g. Office" value="${esc(current.place.split(',')[0])}">
      <button id="save-btn">Save</button>
    </div>
    <button class="linkbtn" id="home-btn">🏠 Set as home</button>`;
}
document.getElementById('detail').addEventListener('click', e => {
  if (!current) return;
  if (e.target.id === 'save-btn') {
    const name = document.getElementById('save-name').value.trim() || current.place;
    const p = { id: 'p' + Date.now(), name, icon: document.getElementById('save-icon').value, lat: current.lat, lng: current.lng };
    places.push(p); savePlaces(); current.saved = p; renderDetail(); refreshPlaceAqi();
  } else if (e.target.id === 'home-btn') {
    const p = { id: 'home', name: 'Home', icon: 'home', lat: current.lat, lng: current.lng };
    places = places.filter(x => x.id !== 'home'); places.unshift(p); savePlaces();
    current.saved = p; renderDetail(); refreshPlaceAqi();
  }
});

// ---------- Home preset ----------
async function presetHome(userAsked) {
  try {
    status('Finding your location for Home…');
    const loc = await getMyLocation();
    status('');
    const p = { id: 'home', name: 'Home', icon: 'home', lat: loc.lat, lng: loc.lng };
    places = places.filter(x => x.id !== 'home'); places.unshift(p); savePlaces();
    showPlace(p); refreshPlaceAqi();
  } catch (e) {
    status(userAsked ? '⚠ ' + e.message + '. Search your area and tap “Set as home”.' : '');
    if (userAsked) setTimeout(() => status(''), 5000);
    renderPlaces();
    // No location on first visit: open on a smog hotspot so the app isn't empty
    if (!userAsked && !current) { map.setView([28.6139, 77.209], 10); selectPoint(28.6139, 77.209, 'New Delhi, India (example)'); }
  }
}

// ---------- Routing ----------
async function osrm(profile, pts, alternatives) {
  const url = `${ROUTER}/${profile}/route/v1/driving/${pts.map(p => p.lng.toFixed(5) + ',' + p.lat.toFixed(5)).join(';')}`
    + `?overview=full&geometries=geojson&alternatives=${alternatives ? 3 : 'false'}`;
  try {
    const d = await fetch(url).then(r => r.json());
    if (d.code !== 'Ok') return [];
    return d.routes.map(r => ({ coords: r.geometry.coordinates.map(([x, y]) => [y, x]), dist: r.distance, dur: r.duration }));
  } catch { return []; }
}

// Router alternatives + two detours through either side, so we compare routes through different areas
async function candidateRoutes(from, to) {
  const prof = MODES[mode].profile, jobs = [osrm(prof, [from, to], true)];
  const km = kmBetween(from, to);
  if (km > 1.5) {
    const cos = Math.cos((from.lat + to.lat) / 2 * Math.PI / 180);
    const dx = (to.lng - from.lng) * cos, dy = to.lat - from.lat, len = Math.hypot(dx, dy);
    const off = 0.22 * len, mid = { lat: (from.lat + to.lat) / 2, lng: (from.lng + to.lng) / 2 };
    for (const s of [1, -1]) {
      const via = { lat: mid.lat + s * (dx / len) * off, lng: mid.lng + s * (-dy / len) * off / cos };
      jobs.push(osrm(prof, [from, via, to], false));
    }
  }
  const all = (await Promise.all(jobs)).flat();
  if (!all.length) return [];
  const fastest = Math.min(...all.map(r => r.dur));
  const out = [];
  for (const r of all.sort((a, b) => a.dur - b.dur)) {
    if (r.dur > fastest * 1.6) continue;   // skip silly detours
    if (out.some(o => Math.abs(o.dist - r.dist) / o.dist < 0.03 && Math.abs(o.dur - r.dur) / o.dur < 0.03)) continue;
    out.push(r);
  }
  return out.slice(0, 4);
}

function samplesAlong(coords, n) {
  const seg = [0];
  for (let i = 1; i < coords.length; i++) seg.push(seg[i - 1] + kmBetween({ lat: coords[i - 1][0], lng: coords[i - 1][1] }, { lat: coords[i][0], lng: coords[i][1] }));
  const total = seg[seg.length - 1], out = [];
  for (let k = 0; k <= n; k++) {
    const d = total * k / n; let i = seg.findIndex(s => s >= d); if (i <= 0) i = 1;
    const t = seg[i] === seg[i - 1] ? 0 : (d - seg[i - 1]) / (seg[i] - seg[i - 1]);
    out.push({ lat: coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, lng: coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t });
  }
  return out;
}

// Pollution along each route -> exposure dose (PM2.5 × time × breathing rate), in rough cigarette-equivalents
async function scoreRoutes(routes) {
  const snap = v => Math.round(v * 20) / 20;   // ~5 km sampling; finer than the model grid isn't real data
  routes.forEach(r => r.samples = samplesAlong(r.coords, 20).map(p => {
    const lat = snap(p.lat), lng = snap(p.lng); return { ...p, key: keyOf(lat, lng), qlat: lat, qlng: lng };
  }));
  const now = Date.now(), need = new Map();
  routes.forEach(r => r.samples.forEach(s => {
    const k = known.get(s.key);
    if ((!k || now - k.t > CACHE_MS || k.pm === undefined) && !need.has(s.key)) need.set(s.key, { lat: s.qlat, lng: s.qlng, key: s.key });
  }));
  const pts = [...need.values()];
  for (let i = 0; i < pts.length; i += 50) await fetchPoints(pts.slice(i, i + 50));
  const aqiList = [...known.values()].filter(p => p.v != null);
  const pmList = [...known.values()].filter(p => p.pm != null).map(p => ({ lat: p.lat, lng: p.lng, v: p.pm }));
  for (const r of routes) {
    r.samples.forEach(s => {
      const k = known.get(s.key);
      s.aqi = k?.v ?? estimate(s.lat, s.lng, aqiList) ?? 0;
      s.pm = k?.pm ?? estimate(s.lat, s.lng, pmList) ?? 0;
    });
    r.avgAqi = r.samples.reduce((a, s) => a + s.aqi, 0) / r.samples.length;
    r.maxAqi = Math.max(...r.samples.map(s => s.aqi));
    r.avgPm = r.samples.reduce((a, s) => a + s.pm, 0) / r.samples.length;
    r.dose = r.avgPm * (r.dur / 3600) * MODES[mode].vent / (22 * 24);
  }
}

// Best departure time in the next 12 h from the hourly forecast at the route's midpoint
async function bestDeparture(route) {
  const mid = route.coords[Math.floor(route.coords.length / 2)];
  try {
    const d = await fetch(`${AQ_URL}?latitude=${mid[0].toFixed(3)}&longitude=${mid[1].toFixed(3)}`
      + '&hourly=pm2_5,us_aqi_ozone&forecast_days=2&timezone=auto&current=us_aqi').then(r => r.json());
    const nowKey = d.current.time.slice(0, 13);
    let start = d.hourly.time.findIndex(t => t.slice(0, 13) >= nowKey); if (start < 0) start = 0;
    let best = null; const nowA = hourlyAqi(d.hourly, start);
    for (let i = 0; i < 12 && start + i < d.hourly.time.length; i++) {
      const a = hourlyAqi(d.hourly, start + i), h = +d.hourly.time[start + i].slice(11, 13);
      if (a == null || h < 6 || h > 22) continue;
      if (!best || a < best.a) best = { a, time: d.hourly.time[start + i], i };
    }
    return { nowA, best };
  } catch { return null; }
}

function tripAdvice(r, minutes) {
  const b = bandOf(r.maxAqi), A = [];
  if (b >= 2 && mode !== 'drive') A.push(['😷', 'Wear a well-fitted N95/KN95 for this trip.']);
  if (mode === 'drive') A.push(b >= 2
    ? ['🚗', 'Keep windows up and set the AC to recirculate. This cuts the particles you breathe in the car by a lot.']
    : ['🚗', 'Air is fine. Windows down is OK.']);
  if (mode === 'cycle' && b >= 3) A.push(['🚲', 'Think about not cycling today. Hard breathing pulls in about 4× more air. Bus, metro or car are better choices.']);
  else if (mode === 'cycle' && b === 2) A.push(['🚲', 'Ride at an easy pace and choose quieter streets over main roads.']);
  if (mode === 'walk' && b >= 3 && minutes > 20) A.push(['🚌', 'This is a long walk in unhealthy air. Take public transport for part of it.']);
  if (mode !== 'drive' && b >= 2) A.push(['🛣️', 'Walk on the side of the pavement away from traffic, and don’t wait right next to idling vehicles at signals or bus stops.']);
  if (b >= 3) A.push(['🏠', 'When you arrive, wash your face and hands, and keep windows closed indoors.']);
  const C = {
    asthma: b >= 1 && ['🫁', 'Asthma: carry your reliever inhaler on this trip. Stop and use it if you start wheezing.'],
    copd: b >= 1 && ['🌬️', 'COPD: go slowly, rest if you get breathless, and carry rescue medicine.'],
    heart: b >= 2 && ['❤️', 'Heart: keep an easy pace. Chest pain or palpitations mean stop and get help.'],
    pregnant: b >= 2 && ['🤰', 'Pregnancy: take the cleanest route even if it’s a bit longer. An N95 is OK to wear if comfortable.'],
    child: b >= 2 && ['🧒', 'Children: prams and kids are at exhaust height, so choose quieter streets and keep them away from the kerb.'],
    elderly: b >= 2 && ['👵', '65+: avoid rushing, and take breaks indoors on long trips.'],
    allergy: b >= 2 && ['🤧', 'Allergies: sunglasses and a mask help. Change clothes when you get there.'],
  };
  for (const k of selected) if (C[k]) A.push(C[k]);
  if (!A.length) A.push(['✅', 'Air along this route is fine. No special precautions needed.']);
  return A;
}

function clearTrip() { trip = null; routeLayer.clearLayers(); }

function drawRoutes() {
  routeLayer.clearLayers();
  trip.routes.forEach((r, i) => {
    if (i === trip.sel) return;
    L.polyline(r.coords, { pane: 'routes', color: '#5b6573', weight: 5, opacity: 0.85, dashArray: '6 8' })
      .on('click', e => { L.DomEvent.stopPropagation(e); trip.sel = i; renderTrip(); }).addTo(routeLayer);
  });
  const r = trip.routes[trip.sel];
  L.polyline(r.coords, { pane: 'routes', color: '#fff', weight: 10, opacity: 0.95 }).addTo(routeLayer);
  // Colour each stretch of the selected route by the air along it
  const n = r.samples.length - 1, per = Math.max(1, Math.floor(r.coords.length / n));
  for (let k = 0; k < n; k++) {
    const seg = r.coords.slice(k * per, k === n - 1 ? r.coords.length : (k + 1) * per + 1);
    if (seg.length < 2) continue;
    const [cr, cg, cb] = aqiRGB((r.samples[k].aqi + r.samples[k + 1].aqi) / 2);
    L.polyline(seg, { pane: 'routes', color: `rgb(${cr},${cg},${cb})`, weight: 6, opacity: 1 }).addTo(routeLayer);
  }
}

function renderTrip() {
  const { from, to, routes, sel, dep } = trip;
  const cleanest = routes.reduce((a, r, i) => r.dose < routes[a].dose ? i : a, 0);
  const fastest = routes.reduce((a, r, i) => r.dur < routes[a].dur ? i : a, 0);
  const r = routes[sel];
  const cards = routes.map((x, i) => {
    const [cr, cg, cb] = aqiRGB(x.avgAqi);
    const saving = i === cleanest && cleanest !== fastest && routes[fastest].dose > 0
      ? ` · <b>${Math.round((1 - x.dose / routes[fastest].dose) * 100)}% less exposure</b> than fastest` : '';
    return `<div class="route-card ${i === sel ? 'sel' : ''}" data-i="${i}">
      <div class="bar" style="background:rgb(${cr},${cg},${cb})"></div>
      <div class="rt">
        <div>${i === cleanest ? '<span class="tag clean">Cleanest air</span>' : ''}${i === fastest ? '<span class="tag">Fastest</span>' : ''}</div>
        <div><b>${fmtMin(x.dur)}</b> · ${fmtKm(x.dist)}</div>
        <div class="muted" style="font-size:12px">Avg AQI ${Math.round(x.avgAqi)} · worst ${Math.round(x.maxAqi)} · ≈ ${x.dose < 0.01 ? '<0.01' : x.dose.toFixed(2)} cigarettes${saving}</div>
      </div></div>`;
  }).join('');

  let depHtml = '';
  if (dep?.best && dep.nowA != null) {
    const gain = dep.nowA > 0 ? Math.round((1 - dep.best.a / dep.nowA) * 100) : 0;
    depHtml = dep.best.i === 0 || gain < 15
      ? `🕒 <b>Now is a good time to go.</b> It doesn’t get much cleaner in the next 12 hours (hourly level ≈ ${dep.nowA}).`
      : `🕒 <b>Leave at ${dep.best.time.slice(11, 16)}</b> if you can: hourly level ≈ ${dep.best.a} vs ${dep.nowA} now (${gain}% cleaner).`;
  }
  const advice = tripAdvice(r, r.dur / 60).map(([i, t]) => `<li><span class="icon">${i}</span>${esc(t)}</li>`).join('');

  document.getElementById('detail').innerHTML = `
    <div class="card">
      <div class="trip-head">
        <button class="mini" id="trip-back" title="Back">←</button>
        <div><div class="place">${esc(from.label)} → ${iconOf(to)} ${esc(to.name)}</div>
        <div class="muted" style="font-size:12px">${MODES[mode].label} · ${routes.length} route${routes.length > 1 ? 's' : ''} compared</div></div>
      </div>
    </div>
    <div class="section"><div class="label">Routes, ranked by the air you’d breathe</div>${cards}</div>
    ${depHtml ? `<div class="section">${depHtml}</div>` : ''}
    <div class="section"><div class="label">Precautions for this trip</div><ul class="advice">${advice}</ul></div>
    <div class="muted" style="font-size:11px;margin-top:10px">Exposure ≈ PM2.5 along the route × time × breathing rate for ${MODES[mode].label.slice(3).toLowerCase()}. Air data is modelled at roughly 10–40 km scale, so routes within one neighbourhood differ mostly by time spent outside. Switching how you travel often matters more.</div>`;
  document.getElementById('trip-back').onclick = () => showPlace(to);
  document.querySelectorAll('.route-card').forEach(el => el.onclick = () => { trip.sel = +el.dataset.i; renderTrip(); });
  drawRoutes();
}

async function routeTo(place) {
  const detail = document.getElementById('detail');
  detail.innerHTML = '<div class="empty">Finding your location…</div>';
  let from;
  try { const loc = await getMyLocation(); from = { ...loc, label: 'You' }; }
  catch {
    const h = homePlace();
    if (h && h.id !== place.id) from = { lat: h.lat, lng: h.lng, label: '🏠 Home' };
    else { detail.innerHTML = '<div class="empty">Allow location access to get routes from where you are.</div>'; return; }
  }
  if (kmBetween(from, place) < 0.3) { showPlace(place); status('You’re already here'); setTimeout(() => status(''), 2500); return; }

  clearTrip();
  detail.innerHTML = `<div class="empty">Comparing routes to ${esc(place.name)}…</div>`;
  const routes = await candidateRoutes(from, place);
  if (!routes.length) { detail.innerHTML = '<div class="empty">⚠ Couldn’t find a route. Try another way of travelling.</div>'; return; }
  detail.innerHTML = '<div class="empty">Checking the air along each route…</div>';
  try { await scoreRoutes(routes); }
  catch (e) { detail.innerHTML = `<div class="empty">⚠ ${esc(e.message)}</div>`; return; }
  const cleanest = routes.reduce((a, r, i) => r.dose < routes[a].dose ? i : a, 0);
  trip = { from, to: place, routes, sel: cleanest, dep: null };
  renderTrip();
  map.fitBounds(L.latLngBounds(routes.flatMap(r => r.coords)), { padding: [40, 40] });
  const dep = await bestDeparture(routes[cleanest]);
  if (trip && trip.to === place) { trip.dep = dep; renderTrip(); }
}

// Clicking empty map leaves the trip view
map.on('click', () => clearTrip());

// ---------- Start ----------
renderModes();
renderPlaces();
if (homePlace()) { showPlace(homePlace()); refreshPlaceAqi(); getMyLocation().catch(() => {}); }
else presetHome(false);
