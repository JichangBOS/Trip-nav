/* Trip-nav: junction-by-junction trail navigation (offline, voice).
   Route files come from the planner: tools/navpack.py -> <plan>-<route>.tnav.json */
'use strict';
const VERSION = 'v0.1.3';
const HEADS_UP_M = 70;     // heads-up distance before a junction
const AT_M = 18;           // speak the cue this close to the junction
const CONFIRM_M = 35;      // confirm after passing the junction
const OFF_M = 35;          // off route beyond this
const BAD_ACC_M = 45;      // ignore GPS fixes worse than this
const DEFAULT_KMH = 3.6;

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { alert('Storage full: delete an old route or walk.'); return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};

/* ---------- geometry ---------- */
const R = 6371000;
function dist(a, b) {
  const k = Math.cos((a[0] + b[0]) * Math.PI / 360);
  const dx = (b[1] - a[1]) * Math.PI / 180 * R * k, dy = (b[0] - a[0]) * Math.PI / 180 * R;
  return Math.hypot(dx, dy);
}
function bearing(a, b) {
  const k = Math.cos(a[0] * Math.PI / 180);
  return (Math.atan2((b[1] - a[1]) * k, b[0] - a[0]) * 180 / Math.PI + 360) % 360;
}
function project(p, a, b) {          // nearest point on segment a-b to p, as [t, distance]
  const k = Math.cos(p[0] * Math.PI / 180);
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
  let t = L ? ((px - ax) * vx + (py - ay) * vy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return [t, dist(p, q)];
}
function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m'; }
function fmtTime(d) { return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }

/* sunset (NOAA approximation), local Date */
function sunset(lat, lon, date) {
  const rad = Math.PI / 180, d = new Date(date);
  const n = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(2000, 0, 1, 12)) / 864e5) + 1;
  const J = n - lon / 360, M = (357.5291 + 0.98560028 * J) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 180 + 102.9372) % 360;
  const Jt = 2451545 + J + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.44 * rad));
  const cosw = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  if (cosw < -1 || cosw > 1) return null;
  const w = Math.acos(cosw) / rad;
  const Jset = Jt + w / 360;
  return new Date((Jset - 2440587.5) * 864e5);
}

/* ---------- speech ---------- */
let lastSpoken = 0, lastText = '';
function say(text, urgent) {
  lastText = text; lastSpoken = Date.now();
  $('lock-cue').textContent = text;
  try {
    if (!('speechSynthesis' in window)) return;
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.0; u.lang = 'en-US';
    speechSynthesis.speak(u);
  } catch (e) { /* speech must never stop navigation */ }
}

/* ---------- screens ---------- */
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  window.scrollTo(0, 0);
  if (id === 'home') renderHome();
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));

/* ---------- routes on the phone ---------- */
function routeIds() { return store.get('tn.routes', []); }
function loadRoute(id) { return store.get('tn.r.' + id, null); }
function saveRoute(pack) {
  const id = (pack.plan + '-' + pack.route_id + '-' + (pack.made || '')).replace(/[^\w-]/g, '');
  pack.id = id;
  if (!store.set('tn.r.' + id, pack)) return null;
  const ids = routeIds().filter((x) => x !== id); ids.unshift(id); store.set('tn.routes', ids);
  return id;
}
function renderHome() {
  $('ver').textContent = VERSION;
  const ul = $('routes'); ul.innerHTML = '';
  const ids = routeIds();
  if (!ids.length) ul.innerHTML = '<li class="muted">No routes yet.</li>';
  ids.forEach((id) => {
    const p = loadRoute(id); if (!p) return;
    const li = document.createElement('li');
    li.innerHTML = `<b>${p.name}</b><span class="small muted">${p.plan} · ${fmtDist(p.length_m)} · ${p.cues.length} junctions · from ${p.lot ? p.lot.name : 'start'}</span>`;
    li.addEventListener('click', () => openPreview(id));
    ul.appendChild(li);
  });
  const lu = $('logs'); lu.innerHTML = '';
  const logs = store.get('tn.logs', []);
  if (!logs.length) lu.innerHTML = '<li class="muted">None yet.</li>';
  logs.forEach((l) => {
    const li = document.createElement('li');
    li.innerHTML = `<b>${l.name}</b><span class="small muted">${new Date(l.start).toLocaleString()} · ${l.n} points</span><div class="row"><button class="btn small">Share GPX</button><button class="btn small danger">Delete</button></div>`;
    const [share, del] = li.querySelectorAll('button');
    share.addEventListener('click', () => shareLog(l.key, l.name));
    del.addEventListener('click', () => { if (confirm('Delete this recorded walk?')) { store.del(l.key); store.set('tn.logs', store.get('tn.logs', []).filter((x) => x.key !== l.key)); renderHome(); } });
    lu.appendChild(li);
  });
}
$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const pack = JSON.parse(await f.text());
    if (pack.format !== 'trip-nav/1' || !pack.route) throw new Error('not a Trip-nav route file');
    const id = saveRoute(pack);
    if (id) openPreview(id);
  } catch (err) { alert('Could not open this file: ' + err.message); }
  e.target.value = '';
});

/* ---------- map ---------- */
function drawMap(el, pack, opts) {
  if (el._map) { el._map.remove(); }
  const map = L.map(el, { zoomControl: false, attributionControl: false });
  el._map = map;
  pack.lines.forEach((ln) => L.polyline(ln.g, ln.road
    ? { color: '#ffffff', weight: 6, opacity: 0.95 }
    : { color: '#8a6d4b', weight: 2.5, dashArray: '5 4', opacity: 0.9 }).addTo(map));
  pack.lines.forEach((ln) => { if (ln.road) L.polyline(ln.g, { color: '#c9c2b2', weight: 1, opacity: 1 }).addTo(map); });
  const rt = L.polyline(pack.route, { color: '#2e7d4f', weight: 5, opacity: 0.9 }).addTo(map);
  if (opts && opts.cues) pack.cues.forEach((c) => L.marker(c.ll, { icon: L.divIcon({ className: '', html: `<div class="cue-pin">${c.n}</div>`, iconSize: [20, 20] }) }).addTo(map));
  if (pack.lot) L.circleMarker(pack.lot.ll, { radius: 7, color: '#1f3b2d', fillColor: '#ffd34d', fillOpacity: 1 }).addTo(map).bindTooltip('P');
  map.fitBounds(rt.getBounds(), { padding: [16, 16] });
  return map;
}

/* ---------- preview ---------- */
let current = null;
function openPreview(id) {
  const p = loadRoute(id); if (!p) return;
  current = p;
  $('pv-name').textContent = p.name;
  $('pv-sum').innerHTML = `<b>${fmtDist(p.length_m)}</b> from ${p.lot ? p.lot.name : 'start'} · ${p.cues.length} junction cues · plan ${p.plan}`;
  const ss = sunset(p.route[0][0], p.route[0][1], new Date());
  const hrs = p.length_m / 1000 / DEFAULT_KMH;
  const latest = ss ? new Date(ss - (hrs * 3600e3) - 30 * 60e3) : null;
  $('pv-day').textContent = ss ? `Sunset today ${fmtTime(ss)}. At ${DEFAULT_KMH} km/h the walk takes about ${Math.round(hrs * 60)} min: start by ${fmtTime(latest)} to finish 30 min before sunset.` : '';
  $('pv-n').textContent = p.cues.length;
  $('pv-cues').innerHTML = p.cues.map((c) => `<li>${c.text} <span class="muted">(${fmtDist(c.at)})</span></li>`).join('');
  show('preview');
  setTimeout(() => drawMap($('pv-map'), p, { cues: true }), 30);
}
$('pv-ok').addEventListener('click', () => openNav(current));
$('pv-del').addEventListener('click', () => {
  if (!current || !confirm('Delete this route from the phone?')) return;
  store.del('tn.r.' + current.id); store.set('tn.routes', routeIds().filter((x) => x !== current.id)); show('home');
});

/* ---------- junction view ---------- */
function junctionSVG(pack, cue) {
  const c = cue.ll;
  const before = alongPoint(pack, cue.i, -25), after = alongPoint(pack, cue.i, 40);
  const hd = bearing(before, c) * Math.PI / 180;
  const S = 1.6, CX = 110, CY = 130;
  const k = Math.cos(c[0] * Math.PI / 180);
  const tr = (p) => {
    const x = (p[1] - c[1]) * Math.PI / 180 * R * k, y = (p[0] - c[0]) * Math.PI / 180 * R;
    const xr = x * Math.cos(hd) - y * Math.sin(hd), yr = x * Math.sin(hd) + y * Math.cos(hd);
    return [CX + xr * S, CY - yr * S];
  };
  const near = (g) => g.some((p) => dist(p, c) < 70);
  const pl = (g, st) => `<polyline points="${g.map((p) => tr(p).map((v) => v.toFixed(1)).join(',')).join(' ')}" ${st}/>`;
  let s = '';
  pack.lines.filter((ln) => near(ln.g)).forEach((ln) => {
    s += pl(ln.g, `fill="none" stroke="${ln.road ? '#6d6d66' : '#5c5a4f'}" stroke-width="${ln.road ? 10 : 7}" stroke-linecap="round" stroke-linejoin="round"`);
  });
  const inPts = slice(pack, cue.i, -45), outPts = slice(pack, cue.i, 55);
  s += pl(inPts, 'fill="none" stroke="#7aa6d6" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"');
  s += pl(outPts, 'fill="none" stroke="#4fd17f" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"');
  const e = tr(outPts[outPts.length - 1]), e0 = tr(outPts[Math.max(0, outPts.length - 2)]);
  const ang = Math.atan2(e[1] - e0[1], e[0] - e0[0]) * 180 / Math.PI;
  s += `<polygon points="0,-13 22,0 0,13" fill="#4fd17f" transform="translate(${e[0].toFixed(1)},${e[1].toFixed(1)}) rotate(${ang.toFixed(1)})"/>`;
  s += `<circle cx="${CX}" cy="${CY}" r="8" fill="#fff" stroke="#000" stroke-width="3"/>`;
  return `<svg viewBox="0 0 220 230" xmlns="http://www.w3.org/2000/svg"><clipPath id="cp"><rect width="220" height="230" rx="12"/></clipPath><g clip-path="url(#cp)">${s}</g><text x="110" y="224" text-anchor="middle" font-size="11" fill="#7f8f86">you arrive from below</text></svg>`;
}
function slice(pack, i, metres) {
  const r = pack.route, out = [r[i]], step = metres < 0 ? -1 : 1;
  let acc = 0, j = i;
  while (j + step >= 0 && j + step < r.length && acc < Math.abs(metres)) { acc += dist(r[j], r[j + step]); j += step; out.push(r[j]); }
  return step < 0 ? out.reverse() : out;
}
function alongPoint(pack, i, metres) { const s = slice(pack, i, metres); return metres < 0 ? s[0] : s[s.length - 1]; }

/* ---------- navigation ---------- */
let nav = null, wakeLock = null, nvMap = null, meMarker = null, watchId = null;
function openNav(pack) {
  const cum = [0];
  for (let i = 1; i < pack.route.length; i++) cum.push(cum[i - 1] + dist(pack.route[i - 1], pack.route[i]));
  nav = { pack, cum, idx: 0, along: 0, cueState: {}, off: 0, offSince: 0, lastOffSay: 0, started: false,
          log: [], logKey: 'tn.log.' + Date.now(), samples: [], warnedDark: false };
  $('nv-cue').textContent = 'Press Start at the lot. Keep the screen on; put the phone in a pocket with the lock on.';
  $('nv-view').innerHTML = '';
  $('nv-prog').textContent = `${fmtDist(pack.length_m)} · ${pack.cues.length} junctions`;
  $('nv-day').textContent = '';
  show('nav');
  setTimeout(() => { nvMap = drawMap($('nv-map'), pack, { cues: true }); }, 30);
}
async function keepAwake() {
  try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); } }
  catch (e) { $('nv-gps').textContent = 'Screen may sleep: set Auto-Lock to Never while walking'; }
}
document.addEventListener('visibilitychange', () => { if (nav && nav.started && document.visibilityState === 'visible') keepAwake(); });

$('nv-start').addEventListener('click', () => {
  if (!nav) return;
  if (nav.started) return;
  nav.started = true; nav.t0 = Date.now();
  $('nv-start').textContent = 'Running';
  say('Navigation started. ' + (nav.pack.cues[0] ? 'First junction in ' + fmtDist(nav.pack.cues[0].at) + '.' : ''), true);
  keepAwake();
  if (!('geolocation' in navigator)) { alert('No GPS available'); return; }
  watchId = navigator.geolocation.watchPosition(onFix, (err) => { $('nv-gps').textContent = 'GPS: ' + err.message; },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  const meta = store.get('tn.logs', []);
  meta.unshift({ key: nav.logKey, name: nav.pack.name, start: Date.now(), n: 0 });
  store.set('tn.logs', meta.slice(0, 20));
});
$('nv-repeat').addEventListener('click', () => { if (lastText) say(lastText, true); });
$('nv-stop').addEventListener('click', () => {
  if (nav && nav.started && !confirm('Stop navigation?')) return;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  speechSynthesis && speechSynthesis.cancel();
  nav = null; $('nv-start').textContent = 'Start';
  show('home');
});

function onFix(pos) {
  if (!nav) return;
  const p = [pos.coords.latitude, pos.coords.longitude], acc = pos.coords.accuracy, now = Date.now();
  $('nv-gps').textContent = `GPS ±${Math.round(acc)} m`;
  $('nv-gps').className = acc > BAD_ACC_M ? 'small warn' : 'muted small';
  // record
  if (!nav.log.length || now - nav.log[nav.log.length - 1][2] > 4000) {
    nav.log.push([+p[0].toFixed(6), +p[1].toFixed(6), now, Math.round(acc)]);
    if (nav.log.length % 5 === 0) saveLog();
  }
  if (nvMap) {
    if (!meMarker || meMarker._map !== nvMap) meMarker = L.circleMarker(p, { radius: 8, color: '#fff', weight: 3, fillColor: '#2f7fff', fillOpacity: 1 }).addTo(nvMap);
    meMarker.setLatLng(p); nvMap.panTo(p, { animate: false });
  }
  if (acc > BAD_ACC_M) return;
  // where are we on the route? Prefer the place that follows on from the last one: the route may pass
  // close to itself (out and back on parallel trails), and GPS jitter must not jump us to the other pass.
  const r = nav.pack.route, wide = nav.off >= 3;
  const lo = wide ? 0 : Math.max(0, nav.idx - 40), hi = wide ? r.length - 1 : Math.min(r.length - 1, nav.idx + 60);
  const walked = nav.lastFixT ? Math.max(0, (now - nav.lastFixT) / 1000 * 2.0) : 0;   // at most ~2 m/s since last fix
  let best = null;
  for (let i = lo; i < hi; i++) {
    const [t, d] = project(p, r[i], r[i + 1]);
    const al = nav.cum[i] + t * (nav.cum[i + 1] - nav.cum[i]);
    const ahead = al - nav.along;
    let cost = d;
    if (ahead > walked + 40) cost += (ahead - walked - 40) * 0.5;   // jumping ahead along the route is unlikely
    if (ahead < -40) cost += (-ahead - 40) * 0.1;                     // going back is possible (a turn-around)
    if (!best || cost < best.cost) best = { i, d, al, cost };
  }
  nav.lastFixT = now;
  if (!best) return;
  if (best.d > OFF_M) {
    nav.off++;
    if (nav.off >= 3) offRoute(p, best, now);
    return;
  }
  if (nav.off >= 3) { say('Back on route.', true); $('nv-cue').textContent = 'Back on route.'; }
  nav.off = 0;
  nav.idx = best.i;
  if (best.al < nav.along - 60) {             // walked back along the route: re-arm the junctions ahead
    nav.along = best.al;
    nav.pack.cues.forEach((c) => { if (c.at > nav.along - 10) delete nav.cueState[c.n]; });
    nav.samples = [];
  } else nav.along = Math.max(nav.along, best.al);
  nav.samples.push([now, nav.along]); while (nav.samples.length && now - nav.samples[0][0] > 6 * 60e3) nav.samples.shift();
  cues(now);
  progress(now, p);
}

function offRoute(p, best, now) {
  const target = nav.pack.route[best.i];
  const b = bearing(p, target), dirs = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  const txt = `Off route. The route is ${fmtDist(best.d)} to the ${dirs[Math.round(b / 45) % 8]}.`;
  $('nv-cue').innerHTML = `<span class="bad">${txt}</span>`;
  if (now - nav.lastOffSay > 30000) { say(txt, true); nav.lastOffSay = now; }
}

function cues(now) {
  const cs = nav.pack.cues;
  if (nav.along > nav.pack.length_m - 25 && !nav.finished) {
    nav.finished = true; say('You are back at the lot. Walk finished.', true);
    $('nv-cue').textContent = 'Finished.'; setView('', 'Finished.'); $('nv-next').textContent = ''; saveLog(); return;
  }
  if (nav.finished) return;
  const next = cs.find((c) => !(nav.cueState[c.n] || {}).done);
  if (!next) {
    if (nav.along > nav.pack.length_m - 30 && !nav.finished) { nav.finished = true; say('You are back at the lot. Walk finished.', true); $('nv-cue').textContent = 'Finished.'; saveLog(); }
    return;
  }
  const st = nav.cueState[next.n] || (nav.cueState[next.n] = {});
  const d = next.at - nav.along;
  const after = cs.find((c) => c.at > next.at);
  $('nv-next').textContent = `Junction ${next.n}/${cs.length} in ${fmtDist(Math.max(0, d))}`;
  if (nav.clearAt && nav.along > nav.clearAt && nav.shown !== next.n) { setView('', $('nv-cue').textContent); nav.clearAt = 0; }
  if (d <= HEADS_UP_M && d > -CONFIRM_M + 5 && nav.shown !== next.n) {
    nav.clearAt = 0;
    nav.shown = next.n;
    $('nv-cue').textContent = next.text;
    setView(junctionSVG(nav.pack, next), next.text);
  }
  if (d <= HEADS_UP_M && d > AT_M && !st.heads) {
    st.heads = true;
    $('nv-cue').textContent = next.text;
    setView(junctionSVG(nav.pack, next), next.text);
    say(`In ${fmtDist(d)}: ${next.text}`);
  }
  if (d <= AT_M && d > -CONFIRM_M && !st.at) {
    st.at = true;
    $('nv-cue').textContent = next.text;
    setView(junctionSVG(nav.pack, next), next.text);
    const close = after && after.at - next.at < 60 ? ` Then in ${fmtDist(after.at - next.at)}, ${after.text}` : '';
    say(next.text + close, true);
  }
  if (d <= -CONFIRM_M + 5 && !st.done) {
    if (d < -150) { st.done = true; return; }   // long past (GPS gap): skip silently
    st.done = true;
    const nx = after ? ` Next junction in ${fmtDist(after.at - nav.along)}.` : '';
    say(`Good. ${next.to ? 'On ' + next.to + '.' : ''}${nx}`);
    $('nv-cue').textContent = after ? `On ${next.to}. Next: ${after.text}` : `On ${next.to}.`;
    nav.clearAt = next.at + 80;
  }
  // reassurance on long quiet stretches
  if (now - lastSpoken > 5 * 60e3 && d > HEADS_UP_M) say(`Still on route. Next junction in ${fmtDist(d)}.`);
}

function progress(now, p) {
  const left = nav.pack.length_m - nav.along;
  let kmh = DEFAULT_KMH;
  if (nav.samples.length > 3) {
    const [t0, a0] = nav.samples[0], [t1, a1] = nav.samples[nav.samples.length - 1];
    if (t1 - t0 > 90e3 && a1 > a0) kmh = Math.max(1.5, Math.min(6, (a1 - a0) / 1000 / ((t1 - t0) / 3600e3)));
  }
  const eta = new Date(now + left / 1000 / kmh * 3600e3);
  const ss = sunset(p[0], p[1], new Date());
  $('nv-prog').textContent = `${fmtDist(nav.along)} done · ${fmtDist(left)} left · ${kmh.toFixed(1)} km/h`;
  if (ss) {
    const margin = (ss - eta) / 60e3;
    $('nv-day').innerHTML = `Back ~${fmtTime(eta)} · sunset ${fmtTime(ss)}`;
    $('nv-day').className = margin < 0 ? 'small bad' : margin < 30 ? 'small warn' : 'small';
    if (margin < 20 && !nav.warnedDark) { nav.warnedDark = true; say(`Daylight warning. At this pace you finish about ${fmtTime(eta)}, sunset is ${fmtTime(ss)}. Consider a shorter way back.`, true); }
  }
}

function saveLog() {
  if (!nav) return;
  store.set(nav.logKey, nav.log);
  const meta = store.get('tn.logs', []); const m = meta.find((x) => x.key === nav.logKey);
  if (m) { m.n = nav.log.length; store.set('tn.logs', meta); }
}
function shareLog(key, name) {
  const pts = store.get(key, []);
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trip-nav ${VERSION}" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name.replace(/[<&]/g, '')}</name><trkseg>` +
    pts.map((q) => `<trkpt lat="${q[0]}" lon="${q[1]}"><time>${new Date(q[2]).toISOString()}</time></trkpt>`).join('') + '</trkseg></trk></gpx>';
  const file = new File([gpx], 'Trip-nav-' + new Date(pts.length ? pts[0][2] : Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.gpx', { type: 'application/gpx+xml' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).catch(() => {});
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
}

/* the junction drawing shows on the nav screen and on the pocket-lock screen */
function setView(svg, text) {
  $('nv-view').innerHTML = svg;
  $('lock-view').innerHTML = svg;
  if (text) $('lock-cue').textContent = text;
}

/* ---------- pocket lock ---------- */
$('nv-lock').addEventListener('click', () => { $('lock').hidden = false; $('lock-cue').textContent = lastText; });
(() => {
  const b = $('unlock'); let t = null;
  const start = (e) => { e.preventDefault(); b.classList.add('holding'); t = setTimeout(() => { $('lock').hidden = true; b.classList.remove('holding'); }, 1500); };
  const end = () => { clearTimeout(t); b.classList.remove('holding'); };
  b.addEventListener('touchstart', start, { passive: false }); b.addEventListener('touchend', end); b.addEventListener('touchcancel', end);
  b.addEventListener('mousedown', start); b.addEventListener('mouseup', end);
  $('lock').addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
})();

/* ---------- start ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
renderHome();
