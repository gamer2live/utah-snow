// Builds each resort's lift and run map from OpenStreetMap and saves it to
// docs/data/osm/<id>.json, so the app's mountain view doesn't depend on the
// public Overpass servers being up. Runs weekly in GitHub Actions. Node 20+, no dependencies.
// The selection logic matches loadOSM() in docs/index.html: a resort's lifts and runs are
// the ones inside its own OpenStreetMap ski-area boundary.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const UA = 'utah-snow-forecast/1.0 (weekly ski map build; github.com/gamer2live/utah-snow)';
const OUT = new URL('./docs/data/osm/', import.meta.url);
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

export const RESORTS = [
  { id: 'alta', name: 'Alta', lat: 40.5884, lon: -111.6386, keys: ['alta'] },
  { id: 'snowbird', name: 'Snowbird', lat: 40.5830, lon: -111.6556, keys: ['snowbird'] },
  { id: 'brighton', name: 'Brighton', lat: 40.5980, lon: -111.5832, keys: ['brighton'] },
  { id: 'solitude', name: 'Solitude', lat: 40.6199, lon: -111.5919, keys: ['solitude'] },
  { id: 'pcm', name: 'Park City Mountain', lat: 40.6514, lon: -111.5080, keys: ['park city', 'canyons'] },
  { id: 'deervalley', name: 'Deer Valley', lat: 40.6374, lon: -111.4783, keys: ['deer valley'] },
  { id: 'snowbasin', name: 'Snowbasin', lat: 41.2160, lon: -111.8569, keys: ['snowbasin'] },
  { id: 'powmow', name: 'Powder Mountain', lat: 41.3790, lon: -111.7807, keys: ['powder mountain', 'powder mtn'] },
  { id: 'nordic', name: 'Nordic Valley', lat: 41.3101, lon: -111.8648, keys: ['nordic valley'] },
  { id: 'beaver', name: 'Beaver Mountain', lat: 41.9682, lon: -111.5440, keys: ['beaver mountain'] },
  { id: 'cherry', name: 'Cherry Peak', lat: 41.9266, lon: -111.7563, keys: ['cherry peak'] },
  { id: 'sundance', name: 'Sundance', lat: 40.3934, lon: -111.5888, keys: ['sundance'] },
  { id: 'brianhead', name: 'Brian Head', lat: 37.7021, lon: -112.8499, keys: ['brian head'] },
  { id: 'eagle', name: 'Eagle Point', lat: 38.3203, lon: -112.3836, keys: ['eagle point'] }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Ask every server at once and take the first good answer: one busy server no longer holds up the whole build.
async function overpass(q) {
  let last;
  for (let round = 0; round < 3; round++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 100000);
    try {
      return await Promise.any(SERVERS.map(async u => {
        const r = await fetch(u, { method: 'POST', signal: ctl.signal, body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA } });
        if (!r.ok) throw new Error(`HTTP ${r.status} from ${u}`);
        const j = await r.json(); if (!j.elements) throw new Error('bad reply from ' + u);
        return j;
      }));
    } catch (e) { last = e.errors ? e.errors[0] : e; } finally { clearTimeout(t); ctl.abort(); }
    await sleep(15000 * (round + 1));
  }
  throw last;
}

export async function buildResort(r) {
  const DEG = Math.PI / 180;
  const lu = await overpass(`[out:json][timeout:120];nwr["landuse"="winter_sports"](around:9000,${r.lat},${r.lon});out geom;`);
  const polys = [];
  for (const e of lu.elements || []) {
    const t = e.tags || {}; if (t.landuse !== 'winter_sports') continue;
    const rings = (e.type === 'way' ? [e.geometry || []] : (e.members || []).filter(m => m.geometry && m.type === 'way').map(m => m.geometry)).filter(g => g.length > 2);
    if (!rings.length) continue;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const segs = [];
    for (const g of rings) for (let i = 0; i < g.length; i++) {
      const p = g[i]; x0 = Math.min(x0, p.lon); x1 = Math.max(x1, p.lon); y0 = Math.min(y0, p.lat); y1 = Math.max(y1, p.lat);
      if (i) segs.push([g[i - 1].lon, g[i - 1].lat, p.lon, p.lat]);
    }
    polys.push({ name: (t.name || '').toLowerCase(), bb: [x0, y0, x1, y1], segs, rings, area: (x1 - x0) * (y1 - y0) });
  }
  let ours = polys.filter(p => r.keys.some(k => p.name.includes(k)));
  if (!ours.length) {
    let best = null, bd = 1e9;
    for (const p of polys) { const d = Math.hypot((p.bb[0] + p.bb[2]) / 2 - r.lon, (p.bb[1] + p.bb[3]) / 2 - r.lat); if (d < bd) { bd = d; best = p; } }
    ours = best && bd < 0.05 ? [best] : [];
  }
  let bb = ours.length ? [Math.min(...ours.map(p => p.bb[0])), Math.min(...ours.map(p => p.bb[1])), Math.max(...ours.map(p => p.bb[2])), Math.max(...ours.map(p => p.bb[3]))] : [r.lon - 0.035, r.lat - 0.03, r.lon + 0.035, r.lat + 0.03];
  const dx = (bb[2] - bb[0]) * 0.08, dy = (bb[3] - bb[1]) * 0.08; bb = [bb[0] - dx, bb[1] - dy, bb[2] + dx, bb[3] + dy];
  const box = `${bb[1]},${bb[0]},${bb[3]},${bb[2]}`;
  await sleep(4000);
  const j = await overpass(`[out:json][timeout:120];(way["piste:type"="downhill"](${box});relation["piste:type"="downhill"](${box});way["aerialway"](${box}););out geom;`);
  const inPoly = (p, x, y) => { if (x < p.bb[0] || x > p.bb[2] || y < p.bb[1] || y > p.bb[3]) return false; let c = false; for (const s of p.segs) if ((s[1] > y) !== (s[3] > y) && x < (s[2] - s[0]) * (y - s[1]) / (s[3] - s[1]) + s[0]) c = !c; return c; };
  const kx = Math.cos(r.lat * DEG);
  const distKm = (p, x, y) => { let d = 1e9; for (const s of p.segs) { const ax = (s[0] - x) * kx, ay = s[1] - y, vx = (s[2] - s[0]) * kx, vy = s[3] - s[1], L = vx * vx + vy * vy; let t = L ? -(ax * vx + ay * vy) / L : 0; t = Math.max(0, Math.min(1, t)); d = Math.min(d, Math.hypot(ax + vx * t, ay + vy * t)); } return d * 111; };
  const oursSet = new Set(ours);
  const owner = g => {
    const step = Math.max(1, Math.floor(g.length / 8)), pts = []; for (let i = 0; i < g.length; i += step) pts.push(g[i]); pts.push(g[g.length - 1]);
    let best = null, bc = 0;
    for (const p of polys) { let n = 0; for (const q of pts) if (inPoly(p, q.lon, q.lat)) n++; if (n > bc || (n === bc && n > 0 && best && p.area < best.area)) { bc = n; best = p; } }
    if (best) return best;
    let nd = 1e9; for (const p of polys) for (const q of [pts[0], pts[pts.length - 1]]) { const d = distKm(p, q.lon, q.lat); if (d < nd) { nd = d; best = p; } }
    return nd < 1.5 ? best : null;
  };
  const mine = g => !ours.length || oursSet.has(owner(g));
  const line = g => g && g.length > 1 ? g.map(p => [+p.lon.toFixed(5), +p.lat.toFixed(5)]) : null;
  const trails = [], lifts = [], areas = [];
  for (const e of j.elements || []) {
    const t = e.tags || {};
    // Piste areas (open bowls, glades) drawn as filled shapes, like a printed trail map.
    if (e.type === 'way' && t['piste:type'] === 'downhill' && t.area === 'yes' && e.geometry && e.geometry.length > 3 && mine(e.geometry)) {
      areas.push({ name: t.name || t['piste:name'] || '', d: t['piste:difficulty'] || 'unknown', glade: t.gladed === 'yes' || /glade|tree/i.test((t['piste:grooming'] || '') + ' ' + (t.name || '')), g: line(e.geometry) });
      continue;
    }
    if (t.aerialway) { if (['pylon', 'station', 'goods', 'zip_line'].includes(t.aerialway)) continue; if (e.geometry && e.geometry.length > 1 && mine(e.geometry)) lifts.push({ name: t.name || 'Unnamed lift', type: t.aerialway, g: line(e.geometry) }); continue; }
    const d = t['piste:difficulty'] || 'unknown', nm = t.name || t['piste:name'] || '';
    if (e.type === 'way') { if (e.geometry && e.geometry.length > 1 && t.area !== 'yes' && mine(e.geometry)) trails.push({ name: nm, d, g: line(e.geometry), glade: /glade|tree/i.test(t['piste:grooming'] || '') }); }
    else if (e.members) for (const mb of e.members) { if (mb.type === 'way' && mb.geometry && mb.geometry.length > 1 && mine(mb.geometry)) trails.push({ name: nm, d, g: line(mb.geometry), glade: false }); }
  }
  // Ski area boundary, for the dashed outline in the mountain view.
  const bnd = ours.flatMap(p => p.rings.map(g => line(g)));
  return { bb: bb.map(v => +v.toFixed(5)), trails, lifts, areas, bnd };
}

// ---------- How well the map matches each resort's own run and lift list ----------
// Same rules as the app: names are compared after dropping words like "lift" or "run", then by containment,
// then by a close spelling. docs/data/aliases.json maps a resort's name to the OpenStreetMap name when they differ.
export const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/\bmtn\.?/g, 'mountain').replace(/ninety-?\s*nine\s*90/g, '9990').replace(/\b(the|lift|chair|chairlift|express|quad|triple|double|six|6-pack|high-speed|gondola|tram|run|trail)\b/g, '').replace(/[^a-z0-9]/g, '');
function editDist(a, b) { if (Math.abs(a.length - b.length) > 2) return 9; let p = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[b.length]; }
export function findIn(keys, name) {
  const n = norm(name); if (!n) return null; if (keys.has(n)) return n;
  // One name inside the other ("Rumble" / "Rumble Upper"): prefer a shared start, then the closest length,
  // so "Rumble" doesn't land on "Grumble Upper".
  let best = null, bs = 1e9;
  for (const k of keys) if (k.length > 3 && (k.includes(n) || n.includes(k))) { const sc = (k.startsWith(n) || n.startsWith(k) ? 0 : 100) + Math.abs(k.length - n.length); if (sc < bs) { bs = sc; best = k; } }
  if (best) return best;
  if (n.length >= 6) { let bd = 9; for (const k of keys) { const d = editDist(n, k); if (d < bd) { bd = d; best = k; } } if (bd <= (n.length >= 9 ? 2 : 1)) return best; }
  return null;
}
export function coverage(map, detail, alias = {}) {
  const tk = new Set(map.trails.map(t => norm(t.name)).filter(Boolean)), lk = new Set(map.lifts.map(l => norm(l.name)).filter(Boolean));
  const seen = new Set(), missing = [], liftsMissing = [];
  let onMap = 0;
  for (const t of detail.trails || []) {
    const n = norm(t.name); if (!n || seen.has(n)) continue; seen.add(n);
    if (findIn(tk, alias[t.name] || t.name)) onMap++; else missing.push(t.name);
  }
  for (const l of detail.lifts || []) if (!findIn(lk, alias[l.name] || l.name)) liftsMissing.push(l.name);
  const resortKeys = new Set([...seen, ...Object.values(alias).map(norm)]);
  const extra = [...new Set(map.trails.map(t => t.name).filter(n => n && !findIn(resortKeys, n)))];
  return { listed: seen.size, onMap, missing, liftsListed: (detail.lifts || []).length, liftsMissing, notListed: extra.slice(0, 80) };
}
// Hand-drawn runs (docs/data/runs-extra.json): new lines where OpenStreetMap has none, and names for unnamed lines.
// The app applies the same file, so the match report counts them.
export function applyExtras(m, x) {
  if (!x) return m;
  const trails = m.trails.map(t => ({ ...t })), kx = Math.cos(m.bb[1] * Math.PI / 180);
  const dist = (g, p) => { let d = 1e9; for (const [a, b] of g) d = Math.min(d, Math.hypot((a - p[0]) * kx, b - p[1])); return d * 111000; };
  for (const n of x.name || []) { let best = null, bd = 40; for (const t of trails) if (!t.name) { const d = dist(t.g, n.near); if (d < bd) { bd = d; best = t; } } if (best) best.name = n.name; }
  for (const a of x.add || []) trails.push({ name: a.name, d: a.d, g: a.g, hand: true });
  return { ...m, trails };
}
async function writeIndex() {
  let status = null, aliases = {}, extras = {};
  try { extras = JSON.parse(await readFile(new URL('../runs-extra.json', OUT), 'utf8')); } catch {}
  try { status = JSON.parse(await readFile(new URL('../status.json', OUT), 'utf8')); } catch {}
  try { aliases = JSON.parse(await readFile(new URL('../aliases.json', OUT), 'utf8')); } catch {}
  const index = { generated: new Date().toISOString(), resorts: {} };
  for (const r of RESORTS) {
    let m = null; try { m = JSON.parse(await readFile(new URL(`${r.id}.json`, OUT), 'utf8')); } catch { continue; }
    m = applyExtras(m, extras[r.id]);
    const e = index.resorts[r.id] = { built: m.built, runs: m.trails.length, lifts: m.lifts.length, handDrawn: m.trails.filter(t => t.hand).length };
    const d = status && status.resorts && status.resorts[r.id] && status.resorts[r.id].detail;
    if (d) e.coverage = coverage(m, d, Object.assign({}, aliases[r.id] && aliases[r.id].trails, aliases[r.id] && aliases[r.id].lifts));
  }
  await writeFile(new URL('index.json', OUT), JSON.stringify(index, null, 1));
  for (const [id, e] of Object.entries(index.resorts)) if (e.coverage) console.log(`${id}: ${e.coverage.onMap}/${e.coverage.listed} of the resort's runs on the map; lifts missing: ${e.coverage.liftsMissing.join(', ') || 'none'}`);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  // --weekly: rebuild a resort only when its saved map is 6 or more days old (the daily job calls it this way).
  // --index: only recompute docs/data/osm/index.json (map dates and how well each map matches the resort's list).
  const args = process.argv.slice(2), weekly = args.includes('--weekly'), only = args.filter(a => !a.startsWith('--')), problems = [];
  if (args.includes('--index')) return writeIndex();
  for (const r of RESORTS) {
    if (only.length && !only.includes(r.id)) continue;
    const file = new URL(`${r.id}.json`, OUT);
    let prev = null; try { prev = JSON.parse(await readFile(file, 'utf8')); } catch {}
    if (weekly && prev && Date.now() - Date.parse(prev.built) < 6 * 864e5) { console.log(`${r.id}: map is recent, skipped`); continue; }
    try {
      const data = await buildResort(r);
      if (!data.lifts.length && !data.trails.length) throw new Error('no lifts or runs found');
      // A sudden big drop usually means a bad server reply, not a real change: keep the last good map.
      if (prev && prev.trails && data.trails.length < prev.trails.length * 0.6) throw new Error(`runs dropped from ${prev.trails.length} to ${data.trails.length}; keeping the old map`);
      await writeFile(file, JSON.stringify({ id: r.id, built: new Date().toISOString(), source: 'OpenStreetMap contributors (ODbL)', ...data }));
      console.log(`${r.id}: ${data.lifts.length} lifts, ${data.trails.length} run segments`);
    } catch (e) { problems.push(`${r.id}: ${e.message}`); console.error(`${r.id}: ${e.message}`); }
    await sleep(3000);
  }
  await writeIndex();
  if (problems.length && problems.length === (only.length || RESORTS.length)) process.exit(1);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
