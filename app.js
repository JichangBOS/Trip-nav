/* Trip-nav: junction-by-junction trail navigation (offline, voice).
   Route files come from the planner: tools/navpack.py -> <plan>-<route>.tnav.json */
'use strict';
const VERSION = 'v0.3.3';
const WALK_HEADS_UP_M = 70;     // heads-up distance before a junction
const WALK_AT_M = 18;           // speak the cue this close to the junction
const CONFIRM_M = 35;      // confirm after passing the junction
const OFF_M = 35;          // off route beyond this
const BAD_ACC_M = 45;      // ignore GPS fixes worse than this
const DEFAULT_KMH = 3.6;
// a trip can start at the park entrance: drive in, pull off, walk, drive out, one line on one map.
// pack.legs = [{mode: 'drive' | 'walk', from, to}] in metres along the route; without legs all of it is walked
const DRIVE_KMH = 25, DRIVE_HEADS_UP_M = 250, DRIVE_AT_M = 50;
const legsOf = (p) => p.legs || [{ mode: 'walk', from: 0, to: p.length_m }];
function modeAt(p, m) { const g = legsOf(p).find((x) => m < x.to) || legsOf(p)[legsOf(p).length - 1]; return g.mode; }
function hoursFor(p, from, walkKmh) {       // time for the rest of the trip, driving and walking apart
  return legsOf(p).reduce((h, g) => h + Math.max(0, g.to - Math.max(g.from, from)) / 1000 / (g.mode === 'drive' ? DRIVE_KMH : walkKmh), 0);
}
function legText(p) { return p.legs ? p.legs.map((g) => `${g.mode} ${fmtDist(g.to - g.from)}`).join(', ') : fmtDist(p.length_m); }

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
    li.innerHTML = `<b>${p.name}</b><span class="small muted">${p.plan} · ${legText(p)} · ${p.cues.length} junctions · from ${p.lot ? p.lot.name : 'start'}</span>`;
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
    del.addEventListener('click', () => { if (confirm('Delete this recorded walk?')) { store.del(l.key); store.del(l.key + '.ev'); store.set('tn.logs', store.get('tn.logs', []).filter((x) => x.key !== l.key)); renderHome(); } });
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
const isFire = (ln) => ln.hw === 'track';
// what is under your feet along the walked part: the nearest mapped way at every ~15 m
function underfoot(pack) {
  if (pack._under) return pack._under;
  const r = pack.route, k = Math.cos(r[0][0] * Math.PI / 180) * 111320, out = [], cell = 0.0006, grid = new Map();
  pack.lines.forEach((ln) => { for (let i = 1; i < ln.g.length; i++) {
    const a = ln.g[i - 1], b = ln.g[i], n = Math.max(1, Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / cell));
    const seen = new Set();
    for (let j = 0; j <= n; j++) { const key = Math.floor((a[0] + (b[0] - a[0]) * j / n) / cell) + '_' + Math.floor((a[1] + (b[1] - a[1]) * j / n) / cell);
      if (!seen.has(key)) { seen.add(key); if (!grid.has(key)) grid.set(key, []); grid.get(key).push([a, b, ln]); } }
  } });
  const d2 = (p, a, b) => { const ax = (a[1] - p[1]) * k, ay = (a[0] - p[0]) * 111320, bx = (b[1] - p[1]) * k, by = (b[0] - p[0]) * 111320, dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0; return Math.hypot(ax + t * dx, ay + t * dy); };
  let cum = 0;
  for (let i = 1; i < r.length; i++) {
    const len = dist(r[i - 1], r[i]), n = Math.max(1, Math.round(len / 15));
    for (let j = 0; j < n; j++) {
      const at = (f) => [r[i - 1][0] + (r[i][0] - r[i - 1][0]) * f, r[i - 1][1] + (r[i][1] - r[i - 1][1]) * f], m = at((j + 0.5) / n);
      let best = null; const y = Math.floor(m[0] / cell), x = Math.floor(m[1] / cell);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) (grid.get((y + u) + '_' + (x + v)) || []).forEach((s) => { const d = d2(m, s[0], s[1]); if (d < 15 && (!best || d < best.d)) best = { d, ln: s[2] }; });
      const w = modeAt(pack, cum + len * (j + 0.5) / n) === 'drive' ? 'drive' : !best ? 'path' : best.ln.road ? 'road' : isFire(best.ln) ? 'fire' : 'path';
      out.push({ a: at(j / n), b: at((j + 1) / n), m: len / n, w });
    }
    cum += len;
  }
  Object.defineProperty(pack, '_under', { value: out, enumerable: false });
  return out;
}
function fireRuns(pack) {
  const runs = []; let cur = null;
  underfoot(pack).forEach((s) => { if (s.w !== 'fire') { cur = null; return; } if (!cur) runs.push(cur = [s.a]); cur.push(s.b); });
  return runs;
}
function underText(pack) {
  const t = { path: 0, fire: 0, road: 0 }; underfoot(pack).forEach((s) => { if (s.w in t) t[s.w] += s.m; });
  const n = t.path + t.fire + t.road; if (!n) return '';
  return 'On foot: ' + [['path', 'footpath'], ['fire', 'fire road'], ['road', 'road']].filter((x) => t[x[0]] >= 0.05 * n).map((x) => `${x[1]} ${Math.round(100 * t[x[0]] / n)}%`).join(', ');
}
function drawMap(el, pack, opts) {
  if (el._map) { el._map.remove(); }
  const map = L.map(el, { zoomControl: false, attributionControl: false });
  el._map = map;
  pack.lines.forEach((ln) => L.polyline(ln.g, ln.road
    ? { color: '#ffffff', weight: 6, opacity: 0.95 }
    : isFire(ln) ? { color: '#8a6d4b', weight: 5, opacity: 0.9 }              // a fire road: a double line
    : { color: '#8a6d4b', weight: 2.5, dashArray: '5 4', opacity: 0.9 }).addTo(map));
  pack.lines.forEach((ln) => { if (isFire(ln)) L.polyline(ln.g, { color: '#ede8da', weight: 2.4, opacity: 1 }).addTo(map); });
  pack.lines.forEach((ln) => { if (ln.road) L.polyline(ln.g, { color: '#c9c2b2', weight: 1, opacity: 1 }).addTo(map); });
  const rt = L.polyline(pack.route, { color: '#2e7d4f', weight: 5, opacity: 0.9 }).addTo(map);
  if (pack.legs) {                                        // the part you drive, in another colour
    const cum = [0]; for (let i = 1; i < pack.route.length; i++) cum.push(cum[i - 1] + dist(pack.route[i - 1], pack.route[i]));
    pack.legs.filter((g) => g.mode === 'drive').forEach((g) => L.polyline(pack.route.filter((q, i) => cum[i] >= g.from - 1 && cum[i] <= g.to + 1), { color: '#c4552d', weight: 5, opacity: 0.9 }).addTo(map));
  }
  fireRuns(pack).forEach((g) => L.polyline(g, { color: '#ffffff', weight: 1.8, opacity: 0.95, interactive: false }).addTo(map));   // the route on a fire road
  if (opts && opts.cues) pack.cues.forEach((c) => L.marker(c.ll, { icon: L.divIcon({ className: '', html: `<div class="cue-pin">${c.n}</div>`, iconSize: [26, 26] }) })
    .on('click', () => openJunction(pack, c)).addTo(map));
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
  $('pv-sum').innerHTML = `<b>${legText(p)}</b> from ${p.lot ? p.lot.name : 'start'} · ${p.cues.length} junction cues<br>${underText(p)}
    <div class="legend"><span><i class="k-path"></i>footpath</span><span><i class="k-fire"></i>fire road</span><span><i class="k-road"></i>road</span><span><i class="k-walk"></i>your walk</span>${p.legs ? '<span><i class="k-drive"></i>drive</span>' : ''}</div>`;
  // conditions (floods): once, here before the start, never during the walk
  const nt = p.notice, el = $('pv-notice'); el.hidden = !nt;
  if (nt) {
    const day = (d) => new Date(d.slice(0, 10) + 'T12:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
    el.className = nt.level === 'stated' || nt.level === 'possible' ? 'bad-day' : '';
    const ask = (/(Check the park's page|Call before you go)\.$/.exec(nt.say) || [''])[0], link = /^https:/.test(nt.url || '') && ask;   // the last sentence is the link
    el.textContent = (link ? nt.say.slice(0, -ask.length) : nt.say + ' ');
    if (link) { const a = document.createElement('a'); a.href = nt.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = ask; el.append(a, ' '); }
    const s = document.createElement('small'); s.textContent = `For ${day(nt.date)}, checked ${day(nt.checked)}.`; el.append(s);
  }
  const ss = sunset(p.route[0][0], p.route[0][1], new Date());
  const hrs = hoursFor(p, 0, DEFAULT_KMH);
  const latest = ss ? new Date(ss - (hrs * 3600e3) - 30 * 60e3) : null;
  $('pv-day').textContent = ss ? `Sunset today ${fmtTime(ss)}. At ${DEFAULT_KMH} km/h on foot the ${p.legs ? 'trip' : 'walk'} takes about ${Math.round(hrs * 60)} min: start by ${fmtTime(latest)} to finish 30 min before sunset.` : '';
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
function junctionSVG(pack, cue, me) {
  const c = cue.ll, sg = cue.rev ? -1 : 1;
  const before = alongPoint(pack, cue.i, -25 * sg);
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
    s += pl(ln.g, `fill="none" stroke="${ln.road ? '#6d6d66' : '#5c5a4f'}" stroke-width="${ln.road ? 10 : isFire(ln) ? 10 : 6}" stroke-linecap="round" stroke-linejoin="round"`);
    if (isFire(ln)) s += pl(ln.g, 'fill="none" stroke="#0b1712" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"');
  });
  const inPts = slice(pack, cue.i, -45 * sg);
  const outPts = cue.rev ? slice(pack, cue.i, -55).reverse() : slice(pack, cue.i, 55);
  s += pl(inPts, 'fill="none" stroke="#7aa6d6" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"');
  s += pl(outPts, 'fill="none" stroke="#4fd17f" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"');
  const e = tr(outPts[outPts.length - 1]), e0 = tr(outPts[Math.max(0, outPts.length - 2)]);
  const ang = Math.atan2(e[1] - e0[1], e[0] - e0[0]) * 180 / Math.PI;
  s += `<polygon points="0,-13 22,0 0,13" fill="#4fd17f" transform="translate(${e[0].toFixed(1)},${e[1].toFixed(1)}) rotate(${ang.toFixed(1)})"/>`;
  s += `<circle cx="${CX}" cy="${CY}" r="7" fill="#fff" stroke="#000" stroke-width="3"/>`;
  if (me) {                                   // where you are now
    let [mx, my] = tr(me);
    const inside = mx > 8 && mx < 212 && my > 8 && my < 222;
    if (inside) s += `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="#2f7fff" stroke="#fff" stroke-width="3"/>`;
    else {                                    // off the drawing: a marker on its edge, pointing to you
      const a = Math.atan2(my - CY, mx - CX), ex = CX + Math.cos(a) * 95, ey = CY + Math.sin(a) * 95;
      s += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="7" fill="none" stroke="#2f7fff" stroke-width="3"/>`;
    }
  }
  return `<svg viewBox="0 0 220 230" xmlns="http://www.w3.org/2000/svg"><clipPath id="cp"><rect width="220" height="230" rx="12"/></clipPath><g clip-path="url(#cp)">${s}</g><text x="110" y="224" text-anchor="middle" font-size="11" fill="#7f8f86">you arrive from below · blue = you</text></svg>`;
}
function slice(pack, i, metres) {
  const r = pack.route, out = [r[i]], step = metres < 0 ? -1 : 1;
  let acc = 0, j = i;
  while (j + step >= 0 && j + step < r.length && acc < Math.abs(metres)) { acc += dist(r[j], r[j + step]); j += step; out.push(r[j]); }
  return step < 0 ? out.reverse() : out;
}
function alongPoint(pack, i, metres) { const s = slice(pack, i, metres); return metres < 0 ? s[0] : s[s.length - 1]; }

/* ---------- trail network (for off-route detection and the way back to the route) ---------- */
function buildNet(pack, cum) {
  const nodes = [], grid = new Map(), CELL = 0.00004;
  const nodeFor = (p, al) => {
    const gx = Math.floor(p[0] / CELL), gy = Math.floor(p[1] / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = grid.get((gx + dx) + ',' + (gy + dy)); if (!l) continue;
      for (const j of l) if (dist(nodes[j].ll, p) < 3) { if (al != null) nodes[j].als.push(al); return j; }
    }
    const j = nodes.length; nodes.push({ ll: p, adj: [], als: al == null ? [] : [al] });
    const key = gx + ',' + gy; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(j);
    return j;
  };
  const link = (a, b) => { if (a === b) return; const L = dist(nodes[a].ll, nodes[b].ll); nodes[a].adj.push([b, L]); nodes[b].adj.push([a, L]); };
  const r = pack.route;
  let prev = null;
  r.forEach((p, i) => { const j = nodeFor(p, cum[i]); if (prev !== null) link(prev, j); prev = j; });
  const offSegs = [];                          // pieces of other trails and roads, not the route itself
  const dRoute = (q) => { let m = 1e9; for (let i = 0; i < r.length - 1; i++) m = Math.min(m, project(q, r[i], r[i + 1])[1]); return m; };
  pack.lines.forEach((ln) => {
    let pj = null;
    ln.g.forEach((p, k) => {
      const j = nodeFor(p, null);
      if (pj !== null) {
        link(pj, j);
        const a = ln.g[k - 1], mid = [(a[0] + p[0]) / 2, (a[1] + p[1]) / 2];
        if (dRoute(mid) > 12) offSegs.push({ a, b: p, ja: pj, jb: j, n: ln.n || (ln.road ? 'a road' : isFire(ln) ? 'a fire road' : 'a path') });
      }
      pj = j;
    });
  });
  return { nodes, offSegs };
}
function nearestOther(p) {
  let best = null;
  for (const s of nav.net.offSegs) {
    const [t, d] = project(p, s.a, s.b);
    if (!best || d < best.d) best = { d, t, s };
  }
  return best;
}
// shortest way along trails from the trail you are on to the route, joining it no earlier than where you left it
function rejoin(p, other) {
  const N = nav.net.nodes, D = new Map(), prev = new Map(), heap = [];
  const push = (j, d, from) => { if (D.has(j) && D.get(j) <= d) return; D.set(j, d); prev.set(j, from); heap.push([d, j]); };
  const s = other.s;
  push(s.ja, dist(p, N[s.ja].ll), -1); push(s.jb, dist(p, N[s.jb].ll), -1);
  const ok = (a) => nav.dir > 0 ? a >= nav.pos - 30 : a <= nav.pos + 30;   // rejoin ahead, in the direction you walk
  while (heap.length) {
    heap.sort((a, b) => b[0] - a[0]);
    const [d, j] = heap.pop();
    if (d > D.get(j)) continue;
    if (d > 2500) break;
    const al = N[j].als.filter(ok);
    if (al.length) {                            // reached the route
      const path = []; for (let x = j; x !== -1; x = prev.get(x)) path.unshift(N[x].ll);
      let acc = 0, aim = path[path.length - 1];
      for (let k = 0; k < path.length; k++) { acc = dist(p, path[k]); if (acc > 25) { aim = path[k]; break; } }
      return { len: d, al: nav.dir > 0 ? Math.min(...al) : Math.max(...al), dir: bearing(p, aim) };
    }
    for (const [k, L] of N[j].adj) push(k, d + L, j);
  }
  return null;
}
const DIRS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const dirWord = (b) => DIRS[Math.round(b / 45) % 8];

/* ---------- events, for testing: stored with the walk and exported as GPX waypoints ---------- */
function event(type, text, p) {
  if (!nav) return;
  const q = p || nav.lastP;
  nav.ev.push({ t: Date.now(), type, text: text || '', lat: q ? +q[0].toFixed(6) : null, lon: q ? +q[1].toFixed(6) : null });
  if (nav.started) store.set(nav.logKey + '.ev', nav.ev);
}

// where the car stays: how far on foot to the trail and how long the walk is, so that you can decide (James, 2026-12-31)
function cueText(pack, c) {
  const legs = pack.legs, i = legs ? legs.findIndex((g) => g.mode === 'walk' && Math.abs(g.from - c.at) < 30) : -1;
  if (i < 0 || c.rev) return c.text;
  const nx = pack.cues.find((x) => x.at > c.at + 5 && x.at < legs[i].to), g = legs[i];
  if (!nx) return c.text;
  return `${c.text} ${/leaving the road|onto the (fire road|path)/.test(nx.text) ? 'The walk leaves the road' : 'The first junction is'} ${fmtDist(nx.at - c.at)} ahead; the whole walk is ${fmtDist(g.to - g.from)}.`;
}

/* ---------- navigation ---------- */
let nav = null, wakeLock = null, nvMap = null, meMarker = null, watchId = null, ticker = null;
function openNav(pack) {
  const cum = [0];
  for (let i = 1; i < pack.route.length; i++) cum.push(cum[i - 1] + dist(pack.route[i - 1], pack.route[i]));
  if (!pack.told) { pack.cues.forEach((c) => { c.text = cueText(pack, c); }); pack.told = true; }
  nav = { pack, cum, idx: 0, along: 0, pos: 0, peak: 0, dir: 1, ralong: 0, rcueState: {}, cueState: {}, off: 0, lastOffSay: 0, started: false, follow: true,
          log: [], ev: [], logKey: 'tn.log.' + Date.now(), samples: [], warnedDark: false, lastFixAny: 0 };
  nav.net = buildNet(pack, cum);
  setCue((pack.legs ? 'Press Start at the park entrance.' : 'Press Start at the lot.') + ' Keep the screen on; put the phone in a pocket with the lock on.');
  clearJunction();
  $('nv-prog').textContent = `${fmtDist(pack.length_m)} · ${pack.cues.length} junctions`;
  $('nv-day').textContent = ''; $('nv-dbg').textContent = '';
  show('nav');
  setTimeout(() => {
    nvMap = drawMap($('nv-map'), pack, { cues: true });
    nvMap.on('dragstart', () => { if (nav) { nav.follow = false; $('nv-follow').classList.add('on'); } });
    nav.doneLine = L.polyline([], { color: '#8e6fd8', weight: 6, opacity: 0.95 }).addTo(nvMap);     // route walked
    nav.trackLine = L.polyline([], { color: '#2f7fff', weight: 2, opacity: 0.7, dashArray: '2 5' }).addTo(nvMap); // your track
  }, 30);
}
function setCue(html, cls) { $('nv-cue').innerHTML = html; $('nv-card').classList.toggle('alert', cls === 'bad'); }
function showJunction(cue) {
  nav.viewCue = cue; $('nv-card').classList.remove('small-jn');
  $('nv-card').classList.add('jn');
  renderJunction();
  $('lock-cue').textContent = cue.text;
}
function renderJunction() {
  if (!nav || !nav.viewCue) return;
  const svg = junctionSVG(nav.pack, nav.viewCue, nav.lastP);
  $('nv-view').innerHTML = svg; $('lock-view').innerHTML = svg;
}
function clearJunction() {
  if (nav) nav.viewCue = null;
  $('nv-view').innerHTML = ''; $('lock-view').innerHTML = '';
  $('nv-card').classList.remove('jn');
}
function centreOn(p) {
  if (!nvMap) return;
  const z = Math.max(nvMap.getZoom(), 17);
  const top = $('nav').classList.contains('full') && !$('nv-card').classList.contains('jn') ? 0 : $('nv-card').offsetHeight;
  const bottom = $('nav').classList.contains('full') ? 0 : $('nv-bottom').offsetHeight;
  const pt = nvMap.project(p, z).subtract([0, (top - bottom) / 2]);
  nvMap.setView(nvMap.unproject(pt, z), z, { animate: false });
}
// a tap on the drawing folds it to a strip, so that the whole map is free; another tap opens it
$('nv-view').addEventListener('click', () => $('nv-card').classList.toggle('small-jn'));
$('nv-follow').addEventListener('click', () => { if (!nav) return; nav.follow = true; $('nv-follow').classList.remove('on'); if (nav.lastP) centreOn(nav.lastP); });
$('nv-fit').addEventListener('click', () => {
  if (!nav || !nvMap) return; nav.follow = false; $('nv-follow').classList.add('on');
  nvMap.fitBounds(L.latLngBounds(nav.pack.route), { padding: [20, 20] });
});
$('nv-full').addEventListener('click', () => {
  $('nav').classList.toggle('full');
  $('nv-full').textContent = $('nav').classList.contains('full') ? '▣' : '⛶';
  setTimeout(() => { if (nvMap) { nvMap.invalidateSize(); if (nav && nav.follow && nav.lastP) centreOn(nav.lastP); } }, 50);
});
$('nv-gps').addEventListener('click', () => { $('nv-dbg').hidden = !$('nv-dbg').hidden; });

async function keepAwake() {
  try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); event('wake lock', 'screen kept on'); } }
  catch (e) { event('wake lock', 'refused: ' + e.message); }
}
document.addEventListener('visibilitychange', () => {
  if (!nav || !nav.started) return;
  event(document.visibilityState === 'visible' ? 'app visible' : 'app hidden', document.visibilityState === 'visible' ? '' : 'GPS and speech pause while hidden');
  if (document.visibilityState === 'visible') keepAwake();
});

$('nv-start').addEventListener('click', () => {
  if (!nav || nav.started) return;
  nav.started = true; nav.t0 = Date.now();
  $('nv-start').textContent = 'Running';
  const meta = store.get('tn.logs', []);
  meta.unshift({ key: nav.logKey, name: nav.pack.name, start: Date.now(), n: 0 });
  store.set('tn.logs', meta.slice(0, 20));
  event('start', VERSION);
  say('Navigation started. ' + (nav.pack.cues[0] ? 'First junction in ' + fmtDist(nav.pack.cues[0].at) + '.' : ''), true);
  keepAwake();
  if (!('geolocation' in navigator)) { alert('No GPS available'); return; }
  watchId = navigator.geolocation.watchPosition(onFix, (err) => {
    $('nv-gps').textContent = 'GPS: ' + err.message; $('nv-gps').className = 'small bad';
    event('gps error', err.message);
    if (err.code === 1) say('Location is blocked. Allow location for Safari websites in Settings.', true);
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  ticker = setInterval(gpsWatch, 1000);
});
function gpsWatch() {
  if (!nav || !nav.started) return;
  const age = nav.lastFixAny ? (Date.now() - nav.lastFixAny) / 1000 : (Date.now() - nav.t0) / 1000;
  if (nav.lastFixAny) {
    $('nv-gps').textContent = `GPS ±${nav.lastAcc} m · ${Math.round(age)} s`;
    $('nv-gps').className = age > 20 ? 'small bad' : nav.lastAcc > BAD_ACC_M ? 'small warn' : 'small ok';
  } else $('nv-gps').textContent = `Waiting for GPS… ${Math.round(age)} s`;
  if (age > 30 && !nav.gpsLost) { nav.gpsLost = true; say('No GPS signal.', true); event('gps lost', `no fix for ${Math.round(age)} s`); }
}
$('nv-repeat').addEventListener('click', () => { if (lastText) say(lastText, true); });
$('nv-stop').addEventListener('click', () => {
  if (nav && nav.started && !confirm('Stop navigation?')) return;
  if (nav && nav.started) { event('stop'); saveLog(); }
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null; clearInterval(ticker);
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  try { speechSynthesis.cancel(); } catch (e) {}
  nav = null; $('nv-start').textContent = 'Start';
  show('home');
});

function onFix(pos) {
  if (!nav) return;
  const p = [pos.coords.latitude, pos.coords.longitude], acc = pos.coords.accuracy, now = Date.now();
  nav.lastFixAny = now; nav.lastAcc = Math.round(acc); nav.lastP = p;
  if (nav.gpsLost) { nav.gpsLost = false; say('GPS is back.'); event('gps back', `±${Math.round(acc)} m`); }
  // record
  if (!nav.log.length || now - nav.log[nav.log.length - 1][2] > 4000) {
    nav.log.push([+p[0].toFixed(6), +p[1].toFixed(6), now, Math.round(acc)]);
    if (nav.trackLine && acc <= BAD_ACC_M) nav.trackLine.addLatLng(p);
    if (nav.log.length % 5 === 0) saveLog();
  }
  if (nvMap) {
    if (!meMarker || meMarker._map !== nvMap) meMarker = L.circleMarker(p, { radius: 8, color: '#fff', weight: 3, fillColor: '#2f7fff', fillOpacity: 1 }).addTo(nvMap);
    meMarker.setLatLng(p);
    if (nav.follow) centreOn(p);
  }
  renderJunction();
  if (acc > BAD_ACC_M) { dbg(null, null, 'fix ignored: ±' + Math.round(acc) + ' m'); return; }
  // where are we on the route? Prefer the place that follows on from the last one: the route may pass
  // close to itself (out and back on parallel trails), and GPS jitter must not jump us to the other pass.
  nav.hist = (nav.hist || []).filter((h) => now - h[0] < 120e3); nav.hist.push([now, p]);
  const head = heading(p);
  const r = nav.pack.route, wide = nav.off >= 3;
  const lo = wide ? 0 : Math.max(0, nav.idx - 40), hi = wide ? r.length - 1 : Math.min(r.length - 1, nav.idx + 60);
  const since = wide && nav.offT ? now - nav.offT : now - (nav.lastFixT || now);
  const driving = modeAt(nav.pack, nav.dir > 0 ? nav.along : nav.ralong) === 'drive';
  const walked = Math.max(0, since / 1000 * (driving ? 14 : 2.0));       // at most ~2 m/s on foot, 14 m/s in the car
  let best = null;
  for (let i = lo; i < hi; i++) {
    const [t, d] = project(p, r[i], r[i + 1]);
    const al = nav.cum[i] + t * (nav.cum[i + 1] - nav.cum[i]);
    // measured from your progress, which only moves on (forward, or backward in return mode); not from the
    // last matched point, which GPS jitter can flip onto the other leg of an out-and-back trail
    const ahead = nav.dir > 0 ? al - nav.along : (nav.pack.length_m - al) - nav.ralong;
    let cost = d, diff = null;
    if (head !== null) {                                              // the way you are walking vs the way the route goes
      let seg = bearing(r[i], r[i + 1]); if (nav.dir < 0) seg = (seg + 180) % 360;
      diff = Math.abs((head - seg + 540) % 360 - 180);
      if (diff > 120) cost += 25; else if (diff > 60) cost += 8;
    }
    // jumping ahead along the route is unlikely while on it. After being off route it may be a shortcut,
    // accepted only when you are clearly walking the route's way there
    if (ahead > walked + 40) cost += (ahead - walked - 40) * (wide && diff !== null && diff < 50 ? 0.005 : 0.5);
    if (ahead < -40) cost += (-ahead - 40) * 0.1;                     // going back is possible (a turn-around)
    if (!best || cost < best.cost) best = { i, d, al, cost, diff };
  }
  nav.lastFixT = now;
  if (!best) return;
  // off route: far from the route, or clearly on another trail that runs near it
  const other = nearestOther(p);
  // the way you walk compared with the route's own forward direction at the matched point
  best.fwd = head === null ? null : Math.abs((head - bearing(r[best.i], r[best.i + 1]) + 540) % 360 - 180);
  // back on route needs to be clearly on it (hysteresis): within 22 m, walking its way, two fixes running
  if (nav.off >= 3) {
    // ...and your direction must be measured along the route (not still the way you came in from the side)
    const onIt = best.d <= 22 && best.diff !== null && best.diff < 50;
    nav.backCount = onIt ? (nav.backCount || 0) + 1 : 0;
    // clearly on the route but going the other way (an explorer comes back to the pull-off and now walks the plan)
    const against = best.d <= 22 && best.diff !== null && best.diff > 130;
    nav.againstCount = against ? (nav.againstCount || 0) + 1 : 0;
    if (nav.againstCount >= 3 && nav.pack.rcues && nav.pack.rcues.length) {
      nav.off = 0; nav.offT = 0; nav.againstCount = 0; nav.idx = best.i; nav.pos = best.al;
      event('back on route', `${Math.round(best.d)} m from route, the other way`, p);
      if (nav.dir < 0) resumeForward(best.al, p); else startReturn(best.al, p);
      cues(now); progress(now, p);
      return;
    }
    if (nav.backCount < 2) {
      nav.off++; dbg(best, nearestOther(p));
      if (best.d <= 22) setCue('Rejoining the route…');           // on it, direction not yet clear: stay quiet
      else offRoute(p, best, nearestOther(p), now, best.d > OFF_M);
      return;
    }
  }
  nav.backCount = 0;
  const far = best.d > OFF_M;
  const parallel = acc <= 25 && best.d > 15 && other && other.d + 8 < best.d;
  dbg(best, other);
  if (far || parallel) {
    nav.off++;
    if (nav.off === 3) { nav.offT = now; event('off route', `${far ? 'far' : 'on another trail'}: ${Math.round(best.d)} m from route, ${other ? Math.round(other.d) : '-'} m from ${other ? other.s.n : '-'}`, p); }
    if (nav.off >= 3) offRoute(p, best, other, now, far);
    return;
  }
  if (nav.off >= 3) {
    const prog0 = nav.dir > 0 ? nav.along : nav.ralong;
    const prog1 = nav.dir > 0 ? best.al : nav.pack.length_m - best.al;
    const skipped = prog1 - prog0;
    const msg = skipped > 250 ? `Back on route. You skipped about ${fmtDist(skipped)} of the route.` : 'Back on route.';
    say(msg, true); setCue(msg); event('back on route', `${Math.round(best.d)} m from route; skipped ${Math.round(Math.max(0, skipped))} m`, p);
    if (skipped > 0) { if (nav.dir > 0) { nav.along = best.al; nav.peak = Math.max(nav.peak, best.al); } else nav.ralong = prog1; }
  }
  nav.off = 0; nav.offT = 0;
  nav.idx = best.i;
  progressOnRoute(best.al, p, best.fwd);
  nav.samples.push([now, nav.dir > 0 ? nav.along : nav.ralong]); while (nav.samples.length && now - nav.samples[0][0] > 6 * 60e3) nav.samples.shift();
  if (nav.doneFrom == null) nav.doneFrom = nav.along;
  drawDone();
  cues(now);
  progress(now, p);
}
// where you are along the route, and which way you are walking it
function progressOnRoute(al, p, fwd) {
  const L = nav.pack.length_m, rc = nav.pack.rcues;
  nav.pos = al;
  if (nav.dir > 0) {
    if (al < nav.along - 60) {                 // walked back along the route
      // turning back: only when you walk the route backwards (your direction opposite to the route's)
      if (rc && rc.length && nav.peak - al > 120 && fwd !== null && fwd > 120) { startReturn(al, p); return; }
      nav.along = al;
      nav.pack.cues.forEach((c) => { if (c.at > nav.along - 10) delete nav.cueState[c.n]; });
      nav.samples = [];
      nav.doneFrom = Math.min(nav.doneFrom, nav.along);
      event('walked back', `along ${Math.round(nav.along)} m`, p);
    } else nav.along = Math.max(nav.along, al);
    nav.peak = Math.max(nav.peak, nav.along);
  } else {
    const r = L - al;
    if (r < nav.ralong - 60) {                 // turned around again: continue the planned route
      if (r < nav.ralong - 120 && fwd !== null && fwd < 60) { resumeForward(al, p); return; }
    } else nav.ralong = Math.max(nav.ralong, r);
  }
}
function startReturn(al, p) {
  const L = nav.pack.length_m;
  nav.dir = -1; nav.ralong = L - al; nav.rcueState = {};
  nav.pack.rcues.forEach((c) => { if (c.at < nav.ralong + 5) nav.rcueState[c.n] = { done: true }; });
  nav.samples = []; clearJunction();
  const msg = 'You are going back the way you came. I will guide you back to the start. Turn around again to continue the planned route.';
  say(msg, true); setCue(msg); event('return mode', `turned back at ${Math.round(nav.peak)} m`, p);
}
function resumeForward(al, p) {
  nav.dir = 1; nav.along = al; nav.peak = al;
  nav.pack.cues.forEach((c) => { if (c.at > al - 10) delete nav.cueState[c.n]; else nav.cueState[c.n] = { done: true }; });
  nav.samples = []; clearJunction();
  say('You are back on the planned direction. Continuing the route.', true); setCue('Continuing the planned route.');
  event('forward again', `at ${Math.round(al)} m`, p);
}

// the part of the route already walked, in another colour: it also shows the direction of the walk
function drawDone() {
  if (!nav.doneLine) return;
  const r = nav.pack.route, c = nav.cum, pts = [];
  const at = (a) => { let i = 0; while (i < c.length - 2 && c[i + 1] < a) i++; const t = c[i + 1] > c[i] ? (a - c[i]) / (c[i + 1] - c[i]) : 0;
    return [i, [r[i][0] + (r[i + 1][0] - r[i][0]) * Math.min(1, Math.max(0, t)), r[i][1] + (r[i + 1][1] - r[i][1]) * Math.min(1, Math.max(0, t))]]; };
  const [i0, p0] = at(nav.doneFrom), [i1, p1] = at(nav.along);
  pts.push(p0); for (let i = i0 + 1; i <= i1; i++) pts.push(r[i]); pts.push(p1);
  nav.doneLine.setLatLngs(pts);
}
// the way you are walking: from where you were at least 25 m ago
function heading(p) {
  const h = nav.hist;
  for (let k = h.length - 2; k >= 0; k--) {
    const dd = dist(h[k][1], p);
    if (dd >= 25) return dd < (nav.pack.legs ? 250 : 120) ? bearing(h[k][1], p) : null;
  }
  return null;
}
function dbg(best, other, note) {
  if ($('nv-dbg').hidden) return;
  $('nv-dbg').textContent = note ? note :
    `along ${Math.round(nav.along)} · route ${Math.round(best.d)} m · other ${other ? Math.round(other.d) + ' m (' + other.s.n + ')' : '-'} · off ${nav.off} · ${VERSION}`;
}

function offRoute(p, best, other, now, far) {
  let txt;
  const way = other && other.d < 20 ? rejoin(p, other) : null;
  if (way && way.len < 1500) {
    const gap = (way.al - nav.pos) * nav.dir;
    const skip = gap > 200 ? ` It skips about ${fmtDist(gap)} of the route.` : '';
    txt = `Off route, on ${other.s.n}. Follow it ${dirWord(way.dir)}; it rejoins the route in about ${fmtDist(way.len)}.${skip}`;
  } else {
    txt = `Off route. The route is ${fmtDist(best.d)} to the ${dirWord(bearing(p, nav.pack.route[best.i]))}.`;
  }
  if (nav.viewCue && dist(p, nav.viewCue.ll) > 80) clearJunction();
  setCue(txt, 'bad');
  $('lock-cue').textContent = txt;
  if (now - nav.lastOffSay > 60000 || nav.off === 3) { say(txt, true); nav.lastOffSay = now; event('said', txt, p); }
}

function cues(now) {
  const back = nav.dir < 0;
  const cs = back ? nav.pack.rcues : nav.pack.cues, CS = back ? nav.rcueState : nav.cueState;
  const prog = back ? nav.ralong : nav.along;
  if (prog > nav.pack.length_m - 25 && !nav.finished) {
    nav.finished = true; say(nav.pack.legs ? 'You are back at the park entrance. Trip finished.' : back ? 'You are back at the start. Walk finished.' : 'You are back at the lot. Walk finished.', true); event('finished');
    setCue('Finished.'); clearJunction(); $('nv-next').textContent = ''; saveLog(); return;
  }
  if (nav.finished) return;
  // junctions already well behind you (started mid-route, or a GPS gap): mark them passed, silently
  for (const c of cs) {
    const sc = CS[c.n] || (CS[c.n] = {});
    if (!sc.done && c.at - prog < -150) { sc.done = true; event('junction skipped', `${c.n}`); }
  }
  const next = cs.find((c) => !(CS[c.n] || {}).done);
  const tag = back ? ' (back)' : '';
  if (!next) return;
  const st = CS[next.n] || (CS[next.n] = {});
  const d = next.at - prog;
  const HEADS_UP_M = next.mode === 'drive' ? DRIVE_HEADS_UP_M : WALK_HEADS_UP_M, AT_M = next.mode === 'drive' ? DRIVE_AT_M : WALK_AT_M;
  const after = cs.find((c) => c.at > next.at);
  $('nv-next').textContent = `${back ? 'Return: j' : 'J'}unction ${next.n}/${cs.length} in ${fmtDist(Math.max(0, d))}`;
  // the drawing stays until 80 m past a junction, or until the next one is near
  if (nav.viewCue && nav.viewCue !== next && prog > nav.viewCue.at + 80) { clearJunction(); setCue('Next: ' + next.text); }
  if (!nav.viewCue && !$('nv-card').classList.contains('alert') && $('nv-cue').textContent.indexOf('Next: ') !== 0 && d > HEADS_UP_M) setCue('Next: ' + next.text);
  if (d <= HEADS_UP_M && d > -CONFIRM_M && nav.viewCue !== next) { showJunction(next); setCue(next.text); }
  if (d <= HEADS_UP_M && d > AT_M && !st.heads) {
    st.heads = true; say(`In ${fmtDist(d)}: ${next.text}`); event('heads-up', `${next.n}: ${Math.round(d)} m`);
  }
  if (d <= AT_M && d > -CONFIRM_M && !st.at) {
    st.at = true;
    const close = after && after.at - next.at < 60 ? ` Then in ${fmtDist(after.at - next.at)}, ${after.text}` : '';
    say(next.text + close, true); event('junction', `${next.n}: ${next.text}`);
  }
  if (d <= -CONFIRM_M + 5 && !st.done) {
    st.done = true;
    if (d < -150) { event('junction skipped', `${next.n} (GPS gap)`); return; }
    const nx = after && after.at - prog > 25 ? ` Next junction in ${fmtDist(after.at - prog)}.` : '';
    say(`Good. ${next.to && next.to !== 'foot' ? 'On ' + next.to + '.' : ''}${nx}`);
    setCue((next.to === 'foot' ? 'Walking.' : `On ${next.to}.`) + (after ? ` Next: ${after.text}` : ''));
  }
  if (now - lastSpoken > 5 * 60e3 && d > HEADS_UP_M) say(`Still on route. Next junction in ${fmtDist(d)}.`);
}

function progress(now, p) {
  const done = nav.dir > 0 ? nav.along : nav.ralong, left = nav.pack.length_m - done;
  let kmh = DEFAULT_KMH;
  if (nav.samples.length > 3) {
    const [t0, a0] = nav.samples[0], [t1, a1] = nav.samples[nav.samples.length - 1];
    if (modeAt(nav.pack, done) === 'walk' && modeAt(nav.pack, a0) === 'walk' && t1 - t0 > 90e3 && a1 > a0) kmh = Math.max(1.5, Math.min(6, (a1 - a0) / 1000 / ((t1 - t0) / 3600e3)));
  }
  const eta = new Date(now + hoursFor(nav.pack, done, kmh) * 3600e3), pace = modeAt(nav.pack, done) === 'drive' ? 'driving' : kmh.toFixed(1) + ' km/h';
  const ss = sunset(p[0], p[1], new Date());
  $('nv-prog').textContent = `${nav.dir > 0 ? '' : '↩ '}${fmtDist(left)} to the start · ${pace}`.replace(/^(?!↩)/, '');
  if (nav.dir > 0) $('nv-prog').textContent = `${fmtDist(nav.along)} · ${fmtDist(left)} left · ${pace}`;
  if (ss) {
    const margin = (ss - eta) / 60e3;
    $('nv-day').innerHTML = `back ${fmtTime(eta).replace(/ ?[AP]M/i,'')} · sun ${fmtTime(ss).replace(/ ?[AP]M/i,'')}`;
    $('nv-day').className = margin < 0 ? 'small bad' : margin < 30 ? 'small warn' : 'small';
    if (margin < 20 && !nav.warnedDark) { nav.warnedDark = true; say(`Daylight warning. At this pace you finish about ${fmtTime(eta)}, sunset is ${fmtTime(ss)}. Consider a shorter way back.`, true); event('daylight warning'); }
  }
}

function saveLog() {
  if (!nav) return;
  store.set(nav.logKey, nav.log);
  store.set(nav.logKey + '.ev', nav.ev);
  const meta = store.get('tn.logs', []); const m = meta.find((x) => x.key === nav.logKey);
  if (m) { m.n = nav.log.length; store.set('tn.logs', meta); }
}
function shareLog(key, name) {
  const pts = store.get(key, []), ev = store.get(key + '.ev', []);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const wpts = ev.filter((e) => e.lat != null).map((e) => `<wpt lat="${e.lat}" lon="${e.lon}"><time>${new Date(e.t).toISOString()}</time><name>${esc(e.type)}</name><desc>${esc(e.text)}</desc></wpt>`).join('');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Trip-nav ${VERSION}" xmlns="http://www.topografix.com/GPX/1/1">${wpts}<trk><name>${esc(name)}</name><trkseg>` +
    pts.map((q) => `<trkpt lat="${q[0]}" lon="${q[1]}"><time>${new Date(q[2]).toISOString()}</time><desc>acc ${q[3] || ''} m</desc></trkpt>`).join('') + '</trkseg></trk></gpx>';
  const file = new File([gpx], 'Trip-nav-' + new Date(pts.length ? pts[0][2] : Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.gpx', { type: 'application/gpx+xml' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).catch(() => {});
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
}

/* ---------- junction detail on tap, and notes for testing ---------- */
let jm = null;
function openJunction(pack, cue) {
  jm = { cue };
  $('jm-title').textContent = cue ? `Junction ${cue.n} · at ${fmtDist(cue.at)}` : 'Note at this spot';
  $('jm-text').textContent = cue ? cue.text : (nav && nav.lastP ? `At ${fmtDist(nav.along)} along the route.` : '');
  $('jm-view').innerHTML = cue ? junctionSVG(pack, cue, nav && nav.lastP && dist(nav.lastP, cue.ll) < 120 ? nav.lastP : null) : '';
  const walking = !!(nav && nav.started);
  $('jm-note').hidden = !walking; $('jm-save').hidden = !walking;
  $('jm-note').value = '';
  $('jmodal').hidden = false;
}
$('jm-close').addEventListener('click', () => { $('jmodal').hidden = true; });
$('jm-save').addEventListener('click', () => {
  const t = $('jm-note').value.trim();
  if (t && nav) { event('note', (jm.cue ? `J${jm.cue.n}: ` : '') + t, jm.cue && !nav.lastP ? jm.cue.ll : nav.lastP); saveLog(); }
  $('jmodal').hidden = true;
});
$('nv-note').addEventListener('click', () => { if (nav) openJunction(nav.pack, null); });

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
