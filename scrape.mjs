// Utah resort status scraper. Runs in GitHub Actions every 15 minutes and writes
// docs/data/status.json (current conditions) and docs/data/observed.json (daily
// measured snowfall history, used to score forecasts). Node 20+, no dependencies.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const UA = 'utah-snow-forecast/1.0 (personal snow dashboard; github.com/gamer2live/utah-snow)';
const OUT = new URL('./docs/data/', import.meta.url);

// Our resort id -> Ski Utah slug
export const RESORTS = {
  alta: 'alta', snowbird: 'snowbird', brighton: 'brighton', solitude: 'solitude',
  pcm: 'park-city-mountain', deervalley: 'deer-valley', snowbasin: 'snowbasin',
  powmow: 'powder-mountain', nordic: 'nordic-valley', beaver: 'beaver-mountain',
  cherry: 'cherry', sundance: 'sundance', brianhead: 'brian-head', eagle: 'eagle-point'
};

async function get(url, type = 'text') {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: type === 'json' ? 'application/json' : 'text/html' }, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return type === 'json' ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}
const num = s => { const m = String(s ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
const decode = s => String(s).replace(/&rdquo;|&ldquo;|&rsquo;|&lsquo;|&deg;|&quot;/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();

// ---------- Ski Utah (all resorts) ----------
export function parseSkiUtah(html) {
  const out = {};
  for (const m of html.matchAll(/<dt[^>]*>([^<]+)<\/dt>\s*<dd[^>]*>([^<]+)<\/dd>/g)) {
    const k = m[1].trim().toLowerCase(), v = decode(m[2]);
    if (k === 'overnight') out.overnight = num(v);
    else if (k === 'past 24 hr') out.h24 = num(v);
    else if (k === 'past 48 hr') out.h48 = num(v);
    else if (k === 'base depth') out.base = num(v);
    else if (k === 'year to date') out.ytd = num(v);
  }
  // Open counts: each progress clock is followed by a title naming what it counts.
  for (const m of html.matchAll(/data-progress-clock='([^']+)'/g)) {
    let v; try { v = JSON.parse(m[1]).value; } catch { continue; }
    const after = html.slice(m.index, m.index + 1500).match(/progress-title ([a-z]+)/);
    const pair = String(v).match(/(\d+)\s*\/\s*(\d+)/);
    if (after && pair) out[{ terrain: 'runs', lift: 'lifts', park: 'parks' }[after[1]] || after[1]] = [Number(pair[1]), Number(pair[2])];
  }
  const up = html.match(/snowreport-updated[\s\S]{0,200}?>(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\+\d\d:\d\d)</);
  if (up) out.updated = new Date(up[1].replace(' ', 'T')).toISOString();
  return out;
}
export function parseGraph(j) {
  const g = j && j.graphdata && j.graphdata.snowfall_last7;
  if (!g) return [];
  const days = g.xAxis && g.xAxis.categories || [], data = g.series && g.series[0] && g.series[0].data || [];
  return days.map((d, i) => ({ date: d, in: typeof data[i] === 'number' ? data[i] : num(data[i] && data[i].y) }));
}

// ---------- Resort feeds (lift-by-lift / run-by-run) ----------
const st = s => { s = String(s ?? '').toLowerCase(); return /hold/.test(s) ? 'hold' : /open|spinning|running/.test(s) && !/closed/.test(s) ? 'open' : /sched|expect|anticip|pending|progress/.test(s) ? 'scheduled' : 'closed'; };
const diff = s => { s = String(s ?? '').toLowerCase().replace(/[_-]/g, ' ');
  return /double|extreme|expert/.test(s) ? 'expert' : /most|black|advanced/.test(s) ? 'advanced' : /more|blue|intermediate/.test(s) ? 'intermediate' : /eas|green|beginner|novice/.test(s) ? 'easy' : /park|terrain/.test(s) ? 'park' : s || null; };
const arr = x => !x ? [] : Array.isArray(x) ? x : [x];

export function parseReportPal(j) {
  const areas = arr(j.facilities && j.facilities.areas && j.facilities.areas.area);
  return {
    updated: j.liftsUpdated || j.updated || null,
    lifts: areas.flatMap(a => arr(a.lifts && a.lifts.lift)).map(l => ({ name: l.name, status: st(l.status), hours: l.openTime && l.closeTime ? `${l.openTime}–${l.closeTime}` : null, wait: num(l.skierWaitTime) })),
    trails: areas.flatMap(a => arr(a.trails && a.trails.trail)).map(t => ({ name: t.name, status: st(t.status), groomed: !!t.groomed, difficulty: diff(t.difficulty) }))
  };
}
export function parseSnowbird(j) {
  const win = x => x.season !== 'summer';
  const upd = Math.max(0, ...arr(j.lift).map(l => l.updated || 0));
  return {
    updated: upd ? new Date(upd * 1000).toISOString() : null,
    lifts: arr(j.lift).filter(win).map(l => ({ name: l.name, status: st(l.status), hours: l.hours || null, wait: num(l.wait_time) })),
    trails: arr(j.trail).filter(t => win(t) && t.include !== false).map(t => ({ name: t.name, status: st(t.status), groomed: t.groom_status === 'groomed', difficulty: diff(t.difficulty), lift: t.lift && t.lift.name || null }))
  };
}
export function parseAlta(html) {
  const m = html.match(/window\.Alta\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
  if (!m) throw new Error('Alta data block not found');
  const A = JSON.parse(m[1]), L = A.liftStatus || {};
  return {
    updated: null,
    lifts: arr(L.lifts).map(l => ({ name: l.name, status: l.open ? 'open' : 'closed', hours: l.opening_at_formatted && l.closing_at_formatted ? `${l.opening_at_formatted}–${l.closing_at_formatted}` : null, wait: null })),
    trails: arr(L.lifts).flatMap(l => arr(l.runs).map(r => ({ name: r.name, status: r.open ? 'open' : st(r.status), groomed: !!r.groomed, difficulty: diff(r.difficulty), lift: l.name }))),
    areas: arr(L.terrainAreas).map(a => ({ name: a.name, status: st(a.status), notes: a.notes || null })),
    gates: arr(L.accessGates).map(g => ({ name: g.name, status: g.open ? 'open' : 'closed' }))
  };
}
// Vail Resorts pages (Park City) embed the full lift and trail feed in the page HTML.
export function parseVail(html) {
  const i = html.indexOf('FR.TerrainStatusFeed');
  if (i < 0) throw new Error('Vail terrain feed not found');
  const s = html.indexOf('{', i);
  let depth = 0, inStr = false, esc = false, e = -1;
  for (let k = s; k < html.length; k++) {
    const c = html[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { e = k + 1; break; }
  }
  if (e < 0) throw new Error('Vail terrain feed truncated');
  const F = JSON.parse(html.slice(s, e));
  const ms = num(String(F.Date || '').replace(/\D+/g, ' '));
  const areas = arr(F.GroomingAreas).filter(a => !/summer/i.test(a.Name || ''));
  // The raw page stores codes; the site's own script turns them into words.
  const liftSt = v => typeof v === 'number' ? (['closed', 'open', 'hold', 'scheduled'][v] || 'closed') : st(v);
  const trailDiff = v => typeof v === 'number' ? ([null, 'easy', 'intermediate', 'advanced', 'expert', 'park'][v] || null) : diff(v);
  return {
    updated: ms ? new Date(ms).toISOString() : null,
    lifts: arr(F.Lifts).map(l => ({ name: l.Name, status: liftSt(l.Status), hours: l.OpenTime && l.CloseTime ? `${l.OpenTime}–${l.CloseTime}` : l.CloseTime ? `until ${l.CloseTime}` : null, wait: num(l.WaitTimeInMinutes), area: l.Mountain || null })),
    trails: areas.flatMap(a => arr(a.Trails).map(t => ({ name: t.Name, status: t.IsOpen ? 'open' : 'closed', groomed: !!t.IsGroomed, difficulty: trailDiff(t.Difficulty), area: a.Name })))
  };
}

const DETAIL = {
  pcm: async () => parseVail(await get('https://www.parkcitymountain.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx')),
  brighton: async () => parseReportPal(await get('https://www.brightonresort.com/api/reportpal?resortName=br&useReportPal=true', 'json')),
  snowbird: async () => parseSnowbird(await get('https://api.snowbird.com/api/v1/dor/lift-trail-report?alphabetical=false', 'json')),
  alta: async () => parseAlta(await get('https://www.alta.com/lift-terrain-status'))
};
const SOURCE = { pcm: 'parkcitymountain.com', brighton: 'brightonresort.com', snowbird: 'snowbird.com', alta: 'alta.com' };

// ---------- Run ----------
async function main() {
  const now = new Date().toISOString(), errors = [], resorts = {};
  await Promise.all(Object.entries(RESORTS).map(async ([id, slug]) => {
    const r = resorts[id] = { skiutah: null, detail: null };
    try {
      r.skiutah = parseSkiUtah(await get(`https://www.skiutah.com/members/${slug}/snowreport`));
      r.skiutah.page = `https://www.skiutah.com/members/${slug}/snowreport`;
      try { r.skiutah.last7 = parseGraph(await get(`https://www.skiutah.com/members/${slug}/graphdata`, 'json')); } catch (e) { errors.push(`${id} graphdata: ${e.message}`); }
    } catch (e) { errors.push(`${id} skiutah: ${e.message}`); }
    if (DETAIL[id]) {
      try { r.detail = { source: SOURCE[id], fetched: now, ...(await DETAIL[id]()) }; }
      catch (e) { errors.push(`${id} detail: ${e.message}`); }
    }
  }));

  await mkdir(OUT, { recursive: true });
  // Keep the last good data for a resort if this run failed for it.
  let prev = null; try { prev = JSON.parse(await readFile(new URL('status.json', OUT), 'utf8')); } catch {}
  for (const id of Object.keys(resorts)) {
    const p = prev && prev.resorts && prev.resorts[id];
    if (!resorts[id].skiutah && p && p.skiutah) resorts[id].skiutah = { ...p.skiutah, stale: true };
    if (DETAIL[id] && !resorts[id].detail && p && p.detail) resorts[id].detail = { ...p.detail, stale: true };
  }
  const body = { resorts, errors };
  const hash = createHash('sha1').update(JSON.stringify(body)).digest('hex');
  if (prev && prev.hash === hash) { console.log('No changes'); }
  else {
    await writeFile(new URL('status.json', OUT), JSON.stringify({ generated: now, hash, ...body }));
    console.log('Wrote status.json');
  }

  // Daily measured snowfall history (date -> inches) for forecast verification.
  let obs = {}; try { obs = JSON.parse(await readFile(new URL('observed.json', OUT), 'utf8')); } catch {}
  let changed = false;
  for (const [id, r] of Object.entries(resorts)) for (const d of (r.skiutah && r.skiutah.last7) || []) {
    if (d.in == null) continue; obs[id] = obs[id] || {};
    if (obs[id][d.date] !== d.in) { obs[id][d.date] = d.in; changed = true; }
  }
  if (changed) { await writeFile(new URL('observed.json', OUT), JSON.stringify(obs)); console.log('Updated observed.json'); }
  if (errors.length) console.warn('Errors:\n' + errors.join('\n'));
  const ok = Object.values(resorts).filter(r => r.skiutah && !r.skiutah.stale).length;
  console.log(`${ok}/${Object.keys(RESORTS).length} resorts updated from Ski Utah`);
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main().catch(e => { console.error(e); process.exit(1); });
