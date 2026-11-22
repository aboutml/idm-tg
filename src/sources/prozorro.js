// Prozorro public API → індикатори O3 (частка ІТ-закупівель) і C4 (конкурентність закупівель).
//
// Офіційного пошуку за ЄДРПОУ чи CPV немає, тому:
// 1) проходимо стрічку змін /tenders з opt_fields=procuringEntity,procurementMethodType,status
//    від 1 січня звітного року й зберігаємо індекс «id закупівлі → ЄДРПОУ замовника»;
// 2) відбираємо закупівлі розпорядників громад;
// 3) завантажуємо їхні повні документи (CPV у items[].classification, вартість у value.amount)
//    і залишаємо ті, що створені у звітному році.
// Усі відповіді кешуються, тож повторний запуск не завантажує дані вдруге.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readCsv, writeCsv } from '../csv.js';
import { mapLimit } from './http.js';

export const API = 'https://public-api.prozorro.gov.ua/api/2.5';
const IT_CPV_PREFIXES = ['302', '48', '72'];
const NON_COMPETITIVE = new Set(['reporting', 'negotiation', 'negotiation.quick']);
export const DONE_STATUSES = new Set(['complete', 'active.awarded', 'active.qualification']);
const OPT = '&opt_fields=procuringEntity,procurementMethodType,status,dateCreated';
const DAY = 24 * 3600 * 1000;

const zread = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
const zwrite = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(v))); };

/**
 * Одне вікно стрічки змін [start, end). Повертає { b, t }: замовників { edrpou: [назва, населений пункт,
 * область, кількість] } і закупівлі звітного року в завершених статусах [[id, edrpou, створено]].
 * Стрічка впорядкована за dateModified за зростанням (параметр descending не передаємо: API трактує
 * будь-яке його значення, навіть 0, як «за спаданням»).
 */
async function crawlWindow(client, startMs, endMs, year) {
  let url = `${API}/tenders?limit=1000&offset=${startMs / 1000}${OPT}`;
  const b = {}, t = [];
  for (let guard = 0; guard < 100000; guard++) {
    const page = await client.getJson(url, false);
    const data = page.data ?? [];
    if (!data.length) break;
    let past = false;
    for (const x of data) {
      const mod = Date.parse(x.dateModified);
      if (mod >= endMs) { past = true; continue; }
      if (mod < startMs) continue;
      const pe = x.procuringEntity ?? {};
      const code = String(pe.identifier?.id ?? '').trim();
      if (!code) continue;
      const rec = b[code] ?? (b[code] = ['', '', '', 0]);
      rec[0] = pe.name ?? rec[0]; rec[1] = pe.address?.locality ?? rec[1]; rec[2] = pe.address?.region ?? rec[2]; rec[3]++;
      const created = String(x.dateCreated ?? '').slice(0, 10);
      if ((!created || created.startsWith(String(year))) && (!x.status || DONE_STATUSES.has(x.status))) t.push([x.id, code, created]);
    }
    const nxt = page.next_page?.uri;
    if (past || !nxt || nxt === url) break;
    url = nxt.includes('opt_fields') ? nxt : nxt + OPT;
  }
  return { b, t };
}

/**
 * Проходить стрічку змін від 1 січня року до `until` паралельними тижневими вікнами. Кожне завершене
 * вікно зберігається в cacheDir/prozorro_feed, тож перерваний запуск продовжується з місця зупинки.
 * Повертає індекс закупівель звітного року в завершених статусах [{id, edrpou, created}] і довідник замовників.
 */
export async function crawlFeed(client, year, cacheDir, { until = new Date(), log = console.log, workers = 6, windowDays = 7 } = {}) {
  const idxPath = path.join(cacheDir, `prozorro_index_${year}.csv.gz`);
  const dirPath = path.join(cacheDir, `prozorro_buyers_${year}.csv`);
  if (fs.existsSync(idxPath) && fs.existsSync(dirPath)) {
    log(`  Prozorro: використовую збережений індекс ${idxPath}`);
    const lines = zlib.gunzipSync(fs.readFileSync(idxPath)).toString('utf8').trim().split('\n');
    const cols = lines[0].split(',');
    const idx = lines.slice(1).map(l => Object.fromEntries(l.split(',').map((v, k) => [cols[k], v])));
    return { index: idx, buyers: readCsv(dirPath) };
  }
  const startMs = Date.UTC(year, 0, 1), untilMs = +until;
  const windows = [];
  for (let s = startMs; s < untilMs; s += windowDays * DAY) {
    const last = s + windowDays * DAY >= untilMs;
    windows.push([s, last ? Infinity : s + windowDays * DAY]); // останнє вікно — до кінця стрічки
  }
  const feedDir = path.join(cacheDir, 'prozorro_feed');
  const buyers = new Map(), byId = new Map();
  const merge = ({ b, t }) => {
    for (const [code, [name, locality, region, n]] of Object.entries(b)) {
      const x = buyers.get(code) ?? { edrpou: code, name: '', locality: '', region: '', n: 0 };
      Object.assign(x, { name: name || x.name, locality: locality || x.locality, region: region || x.region });
      x.n += n;
      buyers.set(code, x);
    }
    for (const r of t) byId.set(r[0], r); // закупівля, змінена під час проходу, може трапитися двічі
  };
  let done = 0;
  await mapLimit(windows, workers, async ([s, e]) => {
    const f = path.join(feedDir, `${year}_${s / 1000}_${Number.isFinite(e) ? e / 1000 : 'end'}.json.gz`);
    let part;
    if (fs.existsSync(f)) part = zread(f);
    else {
      part = await crawlWindow(client, s, e, year);
      zwrite(f, part);
      log(`  Prozorro: вікно ${new Date(s).toISOString().slice(0, 10)} — замовників ${Object.keys(part.b).length}, закупівель ${year} р. ${part.t.length} (${done + 1} з ${windows.length})`);
    }
    done++;
    merge(part);
  });
  const idx = [...byId.values()].map(([id, edrpou, created]) => ({ id, edrpou, created }));
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(idxPath, zlib.gzipSync('id,edrpou,created\n' + idx.map(r => `${r.id},${r.edrpou},${r.created}`).join('\n')));
  writeCsv(dirPath, [...buyers.values()], ['edrpou', 'name', 'locality', 'region', 'n']);
  log(`  Prozorro: ${idx.length} закупівель ${year} р., ${buyers.size} замовників`);
  return { index: idx, buyers: [...buyers.values()] };
}

/** Лише поля, потрібні для індикаторів (повні документи займали б гігабайти). */
const compact = t => ({
  id: t.id, dateCreated: t.dateCreated, status: t.status, procurementMethodType: t.procurementMethodType,
  procuringEntity: { identifier: { id: t.procuringEntity?.identifier?.id } }, value: { amount: t.value?.amount },
  items: (t.items ?? []).map(it => ({ classification: { id: it.classification?.id } })),
});

/** Детермінований генератор псевдовипадкових чисел (mulberry32) для відтворюваного перемішування черги. */
export function seededShuffle(arr, seed) {
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

/**
 * Завантажує документи закупівель. Якщо передано cacheFile, стислі документи дописуються в нього
 * (JSON Lines) і при повторному запуску не завантажуються вдруге. Черга перемішується з фіксованим seed,
 * тож на будь-який момент кеш — випадкова вибірка закупівель кожної громади (попередні O3/C4).
 * cacheOnly: нічого не завантажувати, повернути лише вже наявні документи.
 */
export async function fetchTenders(client, ids, { workers = 8, log = console.log, cacheFile, seed = 20251019, cacheOnly = false } = {}) {
  const have = new Map();
  if (cacheFile && fs.existsSync(cacheFile)) {
    for (const l of fs.readFileSync(cacheFile, 'utf8').split('\n')) if (l) { try { const t = JSON.parse(l); have.set(t.id, t); } catch { /* обірваний рядок */ } }
  }
  const todo = seed == null ? ids.filter(id => !have.has(id)) : seededShuffle(ids.filter(id => !have.has(id)), seed);
  if (have.size || cacheOnly) log(`  з кешу: ${ids.length - todo.length}, завантажити: ${cacheOnly ? 0 : todo.length}${seed == null || cacheOnly ? '' : ` (черга перемішана, seed ${seed}, потоків ${workers})`}`);
  if (cacheOnly) return ids.map(id => have.get(id)).filter(Boolean);
  const out = cacheFile ? fs.createWriteStream(cacheFile, { flags: 'a' }) : null;
  let done = 0;
  const t0 = Date.now();
  await mapLimit(todo, workers, async id => {
    try {
      const t = compact((await client.getJson(`${API}/tenders/${id}`, !cacheFile)).data);
      have.set(id, t);
      out?.write(JSON.stringify(t) + '\n');
    } catch (e) { // пропущені закупівлі фіксуються в журналі, а не зупиняють розрахунок
      log(`  пропущено ${id}: ${e.message}`);
    }
    if (++done % 2000 === 0) {
      const rate = Math.round(done / ((Date.now() - t0) / 60000));
      log(`  завантажено ${done} з ${todo.length} · ${rate}/хв${client.stats ? ` · повторів ${client.stats.retries}, з них 429: ${client.stats.r429}` : ''}`);
    }
  });
  if (out) await new Promise(r => out.end(r));
  return ids.map(id => have.get(id)).filter(Boolean);
}

/** Розпорядники громади серед замовників: рада, виконком, управління, відділи (без підприємств і закладів). */
const INSTITUTION = /комунальн|(^|[ «"(])(кнп|кп|кзо|кз|днз|зош|здо|ззсо|цпмсд)([ »")]|$)|заклад|школ|ліце|гімназ|лікарн|дошкільн|садок|медичн|первинн|бібліотек|будинок культури|палац|музей|спортивн|стадіон|підприємств|товариств|благодійн|громадськ(а|ої) організац/;
const normName = s => String(s ?? '').toLowerCase().replace(/[’ʼ`ʹ]/g, "'").replace(/\s+/g, ' ').trim();

export function matchBuyers(buyers, hromada, oblast, councilPatterns) {
  const p = councilPatterns(hromada, { open: true });
  if (!p) return { status: 'ambiguous', edrpou: [], names: [] };
  const stem = normName(oblast).split(' ')[0].slice(0, 5);
  const hits = buyers.filter(b => {
    const n = normName(b.name);
    return (p.council.test(n) || p.subordinate.test(n)) && !INSTITUTION.test(n);
  });
  const inRegion = hits.filter(b => b.region && (!stem || normName(b.region).includes(stem)));
  const councils = new Set(inRegion.filter(b => p.council.test(normName(b.name))).map(b => b.edrpou));
  if (!inRegion.length) return { status: hits.some(b => !b.region) ? 'ambiguous' : 'none', edrpou: [], names: [] };
  if (councils.size > 1) return { status: 'ambiguous', edrpou: [], names: inRegion.map(b => `${b.edrpou}: ${b.name}`) };
  const sorted = inRegion.sort((a, b) => p.council.test(normName(b.name)) - p.council.test(normName(a.name)) || Number(b.n) - Number(a.n));
  return { status: 'auto', edrpou: sorted.map(b => b.edrpou), names: sorted.map(b => b.name) };
}

const isIt = t => (t.items ?? []).some(it => IT_CPV_PREFIXES.some(p => String(it.classification?.id ?? '').startsWith(p)));

/** O3 — частка ІТ у вартості закупівель, %; C4 — частка вартості конкурентних процедур, %. */
export function indicators(tenders, edrpouToHromada, year) {
  const agg = new Map();
  for (const t of tenders) {
    if (!String(t.dateCreated ?? t.date ?? '').startsWith(String(year))) continue;
    if (!DONE_STATUSES.has(t.status)) continue;
    const h = edrpouToHromada[String(t.procuringEntity?.identifier?.id ?? '')];
    if (!h) continue;
    const amount = Number(t.value?.amount ?? 0) || 0;
    const a = agg.get(h) ?? { total: 0, it: 0, competitive: 0, n: 0 };
    a.total += amount;
    a.n += 1;
    if (isIt(t)) a.it += amount;
    if (!NON_COMPETITIVE.has(t.procurementMethodType)) a.competitive += amount;
    agg.set(h, a);
  }
  const out = {};
  for (const [h, a] of agg) {
    out[h] = {
      O3: a.total > 0 ? Math.round((100 * a.it / a.total) * 1000) / 1000 : NaN,
      C4: a.total > 0 ? Math.round((100 * a.competitive / a.total) * 100) / 100 : NaN,
      prozorro_n: a.n,
      prozorro_total: Math.round(a.total),
    };
  }
  return out;
}
