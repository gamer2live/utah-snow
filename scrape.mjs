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
const decode = s => String(s).replace(/&rdquo;|&ldquo;|&rsquo;|&lsquo;|&deg;|&quot;/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).trim();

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
    trails: areas.flatMap(a => arr(a.trails && a.trails.trail).map(t => ({ name: t.name, status: st(t.status), groomed: !!t.groomed, difficulty: diff(t.difficulty), area: a.name || null })))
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

const strip = s => decode(String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&ndash;|&mdash;|&#8211;|&#8212;/g, '–').replace(/&#0?39;|&#8217;|&rsquo;|’/g, "'").replace(/​/g, '')).replace(/\s+/g, ' ').trim();

// Snowbasin: the mountain report page lists every lift and run in server-rendered tables, grouped by lift.
export function parseSnowbasin(html) {
  const icon = s => (s.match(/mc__icon-([a-z-]+)/) || [])[1] || '';
  const ST = { open: 'open', closed: 'closed', hold: 'hold', delayed: 'hold', scheduled: 'scheduled', expected: 'scheduled' };
  const DF = { easy: 'easy', moderate: 'intermediate', difficult: 'advanced', 'most-difficult': 'expert', 'terrain-park': 'park' };
  const lifts = [], trails = [], gates = [];
  for (const p of html.split(/<h3 class="accordion__heading">/).slice(1)) {
    const area = strip((p.match(/^([\s\S]*?)<\/h3>/) || [])[1] || '').replace(/Toggle accordion/i, '').trim();
    const table = (p.match(/<table[\s\S]*?<\/table>/) || [])[0];
    if (!table) continue;
    const head = strip((table.match(/<thead[\s\S]*?<\/thead>/) || [''])[0]);
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1])).filter(r => r.length >= 2);
    if (/Lift Name/.test(head)) {
      for (const r of rows) lifts.push({ name: strip(r[0]), type: strip(r[1]) || null, status: ST[icon(r[2])] || 'closed', hours: r[3] ? strip(r[3]) || null : null, wait: null });
    } else if (/Trail Name/.test(head)) {
      for (const r of rows) {
        const name = strip(r[0]); if (!name) continue;
        const t = { name, status: ST[icon(r[1])] || 'closed', groomed: r.slice(2).some(c => /mc__icon-groomed/.test(c)), difficulty: DF[icon(r[0])] || null, area: area || null };
        if (/gate/i.test(area)) gates.push({ name, status: t.status }); else trails.push(t);
      }
    }
  }
  if (!lifts.length) throw new Error('Snowbasin lift table not found');
  return { updated: null, lifts, trails, gates };
}

// Powder Mountain: the conditions page loads the resort's own /api/conditions feed (no key).
export function parsePowmow(j) {
  const sectors = arr(j && j.status && j.status.sectorsData).filter(s => !/guided|summer/i.test(s.name || ''));
  const LV = { GREEN_CIRCLE: 'easy', BLUE_SQUARE: 'intermediate', BLACK_DIAMOND: 'advanced', BLACK: 'advanced', DOUBLE_BLACK_DIAMOND: 'expert', TERRAIN_PARKS: 'park' };
  const hrs = x => { const o = arr(x.openingTimesTh)[0]; return o && o.beginTime ? `${o.beginTime}–${o.endTime}` : null; };
  const lifts = [], trails = [], gates = [];
  for (const s of sectors) {
    const area = String(s.name || '').trim() || null;
    for (const l of arr(s.lifts)) lifts.push({ name: String(l.name).trim(), status: st(l.openingStatus), hours: hrs(l), wait: null, area });
    for (const t of arr(s.trails)) {
      if (t.trailType === 'GATE') { gates.push({ name: String(t.name).trim(), status: st(t.openingStatus) }); continue; }
      trails.push({ name: String(t.name).trim(), status: st(t.openingStatus), groomed: /(^|_)GROOMED$/.test(t.groomingStatus || '') && t.groomingStatus !== 'NOT_GROOMED', difficulty: LV[t.trailLevel] || null, area });
    }
  }
  if (!lifts.length) throw new Error('Powder Mountain feed had no lifts');
  return { updated: j.status && j.timestamp ? new Date(j.timestamp).toISOString() : null, lifts, trails, gates };
}

// Sundance: the mountain report page loads the resort's own /api/mountain-information feed (no key).
export function parseSundance(j) {
  const rows = k => arr(j && j[k]).filter(x => x && x.id !== 'open-count' && x.display !== 'no');
  const DF = { green: 'easy', blue: 'intermediate', 'double blue': 'intermediate', black: 'advanced', 'double black': 'expert' };
  const lifts = rows('lift-status').map(l => ({ name: l.Lifts, type: l.type || null, status: st(l.status_value), hours: l.operation_hours || null, wait: null }));
  const trails = rows('grooming').map(t => ({ name: t.Trails, status: /groom/i.test(t.status_value) ? 'open' : st(t.status_value), groomed: /groom/i.test(t.status_value), difficulty: DF[String(t.difficulty || '').toLowerCase()] || null, area: t.type || null }))
    .concat(rows('terrain-parks').map(t => ({ name: t.Trails, status: st(t.status_value), groomed: false, difficulty: 'park', area: 'Terrain Parks' })));
  if (!lifts.length) throw new Error('Sundance feed had no lifts');
  return { updated: null, lifts, trails: trails.filter(t => t.name) };
}

// Brian Head and Nordic Valley (Mountain Capital Partners sites): server-rendered lift list and runs grouped by lift.
export function parseMCP(html) {
  const lifts = [], trails = [];
  const noChair = s => s.replace(/,\s*(Chair|Lift)\s*\w+$/i, '');
  for (const m of html.matchAll(/<li class="m-lift-status-([a-z-]+)">([\s\S]*?)<\/li>/g)) {
    const name = strip((m[2].match(/m-lift-header">([\s\S]*?)<\/h3>/) || [])[1] || '');
    if (!name) continue;
    lifts.push({ name: noChair(name), status: st(m[1]), hours: strip((m[2].match(/Hours:\s*([^<]*)/) || [])[1] || '') || null, wait: null });
  }
  const DF = { green: 'easy', blue: 'intermediate', black: 'advanced', 'double-black': 'expert', park: 'park', 'terrain-park': 'park' };
  for (const sec of html.split('<li class="m-accordion">').slice(1)) {
    const area = noChair(strip((sec.match(/m-lift-header"[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || '')) || null;
    for (const m of sec.matchAll(/<li class="m-filter-target ([^"]+)">([\s\S]*?)<\/li>/g)) {
      const c = m[1], name = strip((m[2].match(/<h4[^>]*>([\s\S]*?)<\/h4>/) || [])[1] || '');
      if (!name) continue;
      const d = (c.match(/m-filter-value-(double-black|green|blue|black|terrain-park|park)\b/) || [])[1];
      trails.push({ name, status: /m-filter-value-open\b/.test(c) ? 'open' : 'closed', groomed: /m-filter-value-groomed\b/.test(c), difficulty: DF[d] || null, area });
    }
  }
  if (!lifts.length) throw new Error('lift list not found');
  return { updated: null, lifts, trails };
}

// Beaver Mountain: server-rendered accordion, one item per lift with its runs.
export function parseBeaver(html) {
  const i = html.indexOf('id="status-accordian"'); if (i < 0) throw new Error('Beaver status list not found');
  const end = html.indexOf('New Snow', i), body = html.slice(i, end > i ? end : undefined);
  const DF = { green: 'easy', blue: 'intermediate', black: 'advanced', doubleblack: 'expert', 'double-black': 'expert', terrain: 'park', park: 'park' };
  const s2 = s => /open|groomed/i.test(s) ? 'open' : /hold/i.test(s) ? 'hold' : 'closed';
  const lifts = [], trails = [];
  for (const it of body.split(/<li class="accordion-item/).slice(1)) {
    const a = it.match(/<a [^>]*>([\s\S]*?)<span>([\s\S]*?)<\/span>\s*<\/a>/); if (!a) continue;
    const lift = strip(a[1]).replace(/\s+Lift$/i, '').replace(/\s+conveyor$/i, ' Conveyor');
    lifts.push({ name: lift, status: s2(strip(a[2])), hours: null, wait: null });
    for (const t of it.matchAll(/<li class="([^"]*)">([\s\S]*?)<span>([\s\S]*?)<\/span>\s*<\/li>/g)) {
      const cls = t[1].toLowerCase().split(/\s+/), d = cls.find(c => DF[c]); if (!d) continue;
      const s = strip(t[3]);
      trails.push({ name: strip(t[2]), status: s2(s), groomed: /groomed/i.test(s), difficulty: DF[d], area: lift });
    }
  }
  if (!lifts.length) throw new Error('Beaver lift list empty');
  return { updated: null, lifts, trails };
}

// Cherry Peak (Wix site): the ski report is a sequence of text boxes: name, status, groomed.
export function parseCherry(html) {
  const toks = [...html.matchAll(/data-testid="richTextElement"[^>]*>([\s\S]*?)<\/div>/g)].map(m => strip(m[1])).filter(Boolean);
  const SEC = { 'lifts': 'lift', 'easiest trails': 'easy', 'more difficult trails': 'intermediate', 'most difficult trails': 'advanced', 'expert trails': 'expert', 'terrain parks': 'park' };
  const lifts = [], trails = []; let sec = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], k = t.toLowerCase();
    if (SEC[k] && /^status$/i.test(toks[i + 1] || '')) { sec = SEC[k]; i += /^groomed$/i.test(toks[i + 2] || '') ? 2 : 1; continue; }
    if (!sec) continue;
    const s = toks[i + 1] || '';
    if (!/^(open|closed|on hold|hold)$/i.test(s)) { if (/webcam|sponsored/i.test(t)) break; continue; }
    const g = toks[i + 2] || '', hasG = /^(un)?groomed$/i.test(g);
    if (sec === 'lift') lifts.push({ name: t, status: st(s), hours: null, wait: null });
    else trails.push({ name: t, status: st(s), groomed: /^groomed$/i.test(g), difficulty: sec, area: null });
    i += hasG ? 2 : 1;
  }
  if (!lifts.length) throw new Error('Cherry Peak lift list not found');
  return { updated: null, lifts, trails };
}

// Eagle Point: one table per lift, its runs listed under it.
export function parseEagle(html) {
  const DF = { green: 'easy', blue: 'intermediate', black: 'advanced', 'double-black': 'expert', orange: 'park', park: 'park' };
  const lifts = [], trails = [];
  for (const tb of html.matchAll(/<table class="runs-table"[\s\S]*?<\/table>/g)) {
    const lab = tb[0].match(/class="label">([\s\S]*?)<\/td>\s*<td class="main-status[^"]*">([\s\S]*?)<\/td>/);
    const area = lab ? strip(lab[1]) : null, park = /terrain park/i.test(area || '');
    if (lab && !park) lifts.push({ name: area, status: st(strip(lab[2])), hours: null, wait: null });
    for (const r of tb[0].matchAll(/<tr><td>(<span class="difficulty-[^"]*"><\/span>)?([\s\S]*?)<\/td><td>([\s\S]*?)<\/td>(?:<td>([\s\S]*?)<\/td>)?<\/tr>/g)) {
      const d = r[1] ? (r[1].match(/difficulty-(double-black|green|blue|black|orange|park)"/) || [])[1] : null;
      trails.push({ name: strip(r[2]), status: st(strip(r[3])), groomed: /groom/i.test(strip(r[4] || '')), difficulty: DF[d] || (park ? 'park' : null), area });
    }
  }
  if (!lifts.length) throw new Error('Eagle Point lift tables not found');
  return { updated: null, lifts, trails };
}

// Solitude and Deer Valley (Alterra) draw their lift and trail lists in the browser, so these two pages
// are opened in a headless Chrome and read the way a visitor sees them. This runs inside the page.
export function extractMtnfeed() {
  const txt = e => e ? e.textContent.replace(/\s+/g, ' ').trim() : '';
  const area = li => { for (let n = li; n && n !== document.body; n = n.parentElement) { const c = String(n.className || ''); if (/Accordion_accordion/.test(c) && !/Content|Pseudo/.test(c)) { const h = n.querySelector('[class*=Accordion_accordionHeader],[class*=accordionTitle],button,h3,h4'); if (h) return txt(h); } } return null; };
  const diff = li => { const i = li.querySelector('i[class*="fa-ski-"],i[class*="fa-terrain"],i[class*="fa-park"]'); const c = i ? i.className : '';
    return /double-black|extreme/.test(c) ? 'expert' : /black/.test(c) ? 'advanced' : /blue/.test(c) ? 'intermediate' : /green/.test(c) ? 'easy' : /terrain|park/.test(c) ? 'park' : null; };
  return {
    lifts: [...document.querySelectorAll('li[class*="Lift_lift"]')].map(li => ({ name: txt(li.querySelector('[class*="Lift_name"]')), status: txt(li.querySelector('[class*="Lift_status"]')), hours: txt(li.querySelector('[class*="Lift_timing"]')) || null, area: area(li) })),
    trails: [...document.querySelectorAll('li[class*="TrailWidget_trail"]')].map(li => ({ name: txt(li.querySelector('[class*="TrailWidget_name"]')), status: txt(li.querySelector('[class*="TrailWidget_status"]')), groomed: !!li.querySelector('i[class*="fa-grooming"]'), difficulty: diff(li), area: area(li) }))
  };
}
let browserP = null;
async function rendered(url, waitFor, fn) {
  if (!browserP) browserP = import('playwright').then(({ chromium }) => chromium.launch());
  const browser = await browserP;
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 utah-snow-forecast/1.0 (+github.com/gamer2live/utah-snow)', viewport: { width: 1280, height: 900 } });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector(waitFor, { timeout: 45000 });
    await page.waitForTimeout(1500);
    return await page.evaluate(fn);
  } finally { await ctx.close(); }
}
async function mtnfeed(url) {
  let r;
  try { r = await rendered(url, 'li[class*="TrailWidget_trail"]', extractMtnfeed); }
  catch (e) { await new Promise(res => setTimeout(res, 8000)); r = await rendered(url, 'li[class*="TrailWidget_trail"]', extractMtnfeed); } // one retry: these sites sometimes drop the first connection
  if (!r.lifts.length) throw new Error('no lifts on page');
  return { updated: null, lifts: r.lifts.map(l => ({ ...l, status: st(l.status), wait: null })), trails: r.trails.filter(t => t.name).map(t => ({ ...t, status: st(t.status) })) };
}

const DETAIL = {
  pcm: async () => parseVail(await get('https://www.parkcitymountain.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx')),
  brighton: async () => parseReportPal(await get('https://www.brightonresort.com/api/reportpal?resortName=br&useReportPal=true', 'json')),
  snowbird: async () => parseSnowbird(await get('https://api.snowbird.com/api/v1/dor/lift-trail-report?alphabetical=false', 'json')),
  alta: async () => parseAlta(await get('https://www.alta.com/lift-terrain-status')),
  snowbasin: async () => parseSnowbasin(await get('https://www.snowbasin.com/the-mountain/mountain-report/')),
  powmow: async () => parsePowmow(await get('https://powdermountain.com/api/conditions', 'json')),
  sundance: async () => parseSundance(await get('https://www.sundanceresort.com/api/mountain-information', 'json')),
  brianhead: async () => parseMCP(await get('https://www.brianhead.com/weather-conditions-webcams/')),
  nordic: async () => parseMCP(await get('https://www.nordicvalley.ski/nordic-valley-weather-conditions-webcams/')),
  beaver: async () => parseBeaver(await get('https://www.skithebeav.com/mountain/conditions/')),
  cherry: async () => parseCherry(await get('https://www.skicpr.com/ski-report')),
  eagle: async () => parseEagle(await get('https://www.eaglepointresort.com/mountain-conditions/')),
  solitude: async () => mtnfeed('https://www.solitudemountain.com/mountain-and-village/conditions-and-maps'),
  deervalley: async () => mtnfeed('https://www.deervalley.com/explore-the-mountain/mountain-report')
};
const SOURCE = { pcm: 'parkcitymountain.com', brighton: 'brightonresort.com', snowbird: 'snowbird.com', alta: 'alta.com', snowbasin: 'snowbasin.com',
  powmow: 'powdermountain.com', sundance: 'sundanceresort.com', brianhead: 'brianhead.com', nordic: 'nordicvalley.ski', beaver: 'skithebeav.com',
  cherry: 'skicpr.com', eagle: 'eaglepointresort.com', solitude: 'solitudemountain.com', deervalley: 'deervalley.com' };
// A run can't be open if nothing is turning: some resorts leave last season's run status up until they open.
function sanity(d) {
  // Cross-country and snowshoe trails aren't on the downhill map.
  // (Match the area name exactly: Nordic Valley's own lifts and runs carry "Nordic" in their names.)
  d.trails = (d.trails || []).filter(t => !/^nordic(\s+(center|trails?|area))?$/i.test(t.area || '') && !/nordic ski|ski track|cross.?country|snowshoe/i.test(t.name));
  if (d.lifts && d.lifts.length && !d.lifts.some(l => ['open', 'hold', 'scheduled'].includes(l.status)))
    for (const t of d.trails || []) if (t.status === 'open') { t.status = 'closed'; t.listed = 'open'; }
  return d;
}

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
      try { r.detail = sanity({ source: SOURCE[id], fetched: now, ...(await DETAIL[id]()) }); }
      catch (e) { errors.push(`${id} detail: ${e.message}`); }
    }
  }));
  if (browserP) { try { await (await browserP).close(); } catch {} }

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
  for (const [id, r] of Object.entries(resorts)) if (r.detail) console.log(`${id}: ${r.detail.lifts.length} lifts, ${r.detail.trails.length} runs${r.detail.stale ? ' (kept from last run)' : ''}`);
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main().catch(e => { console.error(e); process.exit(1); });
