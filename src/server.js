// Локальна вебплатформа «ГромадаПульс» (індекс IDM_TG): HTTP-сервер (node:http, без зовнішніх фреймворків) + API.
//
//   GET  /api/meta                          — індикатори, субіндекси, рівні, словник, стан даних
//   GET  /api/hromadas                      — перелік громад із підсумковими показниками
//   GET  /api/hromadas/:katottg             — профіль громади (усі значення, ранги, медіани області)
//   GET  /api/hromadas/:katottg/template    — анкета самооцінки (Excel) для громади
//   POST /api/hromadas/:katottg/survey      — завантаження заповненої анкети (тіло — файл .xlsx)
//   POST /api/hromadas/:katottg/fetch       — оновлення відкритих даних громади (фонове завдання)
//   GET  /api/jobs/:id                      — стан фонового завдання та журнал
//   GET  /report/:katottg                   — звіт про цифрову зрілість громади (HTML для друку в PDF)
//   GET  /api/validation                    — зв'язок IDM-OD з населенням і доходами, Moran's I
//   GET  /api/quality                       — зведення якості даних (зіставлення, покриття, пропуски, аномалії)
//   POST /api/export                        — таблиця { name, header, rows } як XLSX
//   POST /api/snapshot                      — знімок даних (папка data/snapshots/<дата>/ + книга XLSX)
// Сервер слухає лише 127.0.0.1: платформа призначена для роботи на власному комп'ютері.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR, loadConfig } from './config.js';
import { csvText, readCsv, writeCsv } from './csv.js';
import { validation } from './validation.js';
import { reportData, reportHtml } from './hromadaReport.js';
import { CODEBOOK_HEADER, codebookRows, makeSnapshot, qualitySummary, xlsxBuffer } from './export.js';
import { Dataset, ROADMAP, groupMedians, oblastMedians, similarGroup, summary } from './platform.js';
import { readFilled, writeTemplate } from './selfassessment.js';
import { collectOpenData } from './sources/index.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(ROOT, 'web');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const ID_RE = /^[A-Za-z0-9_-]{2,40}$/;
const MAX_UPLOAD = 20 * 1024 * 1024;

const medianOf = xs => {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.ceil((v.length - 1) / 2)]) / 2 : null;
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

function readBody(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Файл завеликий')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Створює обробник запитів. options:
 *   dataDir — папка реальних даних (crosswalk*.csv, open_data*.csv, surveys/);
 *   cfg     — конфігурація моделі (за замовчуванням config/*.yaml);
 *   collect — функція збору відкритих даних (підміняється в тестах).
 */
export function createApp({ dataDir = 'data', cfg = loadConfig(), collect = collectOpenData, year } = {}) {
  const ds = new Dataset('real', 'Реальні дані', dataDir);
  const validationCache = { state: null, value: null };
  // медіани країни перераховуються лише при зміні даних
  const countryCache = { state: null, value: null };
  const countryMedians = st => (countryCache.state === st ? countryCache.value : Object.assign(countryCache, { state: st, value: groupMedians(cfg, st.records) }).value);
  const jobs = new Map();
  let running = null;

  const findRecord = async (ds, id) => {
    if (!ID_RE.test(id)) throw new HttpError(400, 'Некоректний код громади');
    const st = await ds.load(cfg);
    const rec = st.byId.get(id);
    if (!rec) throw new HttpError(404, `Громаду ${id} не знайдено`);
    return { st, rec };
  };

  const meta = async () => {
    const st = await ds.load(cfg);
    const info = {
      dir: path.resolve(ds.dir), count: st.records.length, updated: st.updated ?? null, errors: st.errors,
      files: Object.fromEntries(Object.entries(st.files).map(([k, v]) => [k, v.map(f => path.basename(f))])),
    };
    return {
      subindices: cfg.subindices,
      indicators: cfg.indicators.map(i => ({
        code: i.code, name: i.name, subindex: i.subindex, source: i.source, source_detail: i.source_detail ?? '',
        definition: i.definition ?? '', type: i.type, short_name: i.short_name ?? i.name, unit: i.unit ?? '', scale_max: i.scale_max ?? null,
        plain: i.plain ?? '', why: i.why ?? '', source_url: i.source_url ?? '', actions: i.actions ?? [], index: i.index !== false, direction: i.direction, goalposts: i.goalposts, transform: i.transform, weight: i.weight,
      })),
      context: cfg.context,
      glossary: cfg.glossary,
      platform: cfg.platform,
      levels: cfg.model.levels,
      model: { aggregation: cfg.model.aggregation, subindex_weights: cfg.model.subindex_weights, min_coverage: cfg.model.min_coverage, typology_threshold: cfg.model.typology_threshold },
      roadmap: ROADMAP,
      data: info,
      default_year: year ?? new Date().getFullYear() - 1,
    };
  };

  async function fetchJob(ds, rec, { year: y, sources }) {
    const allowed = ['datagov', 'openbudget', 'prozorro'];
    const want = new Set((sources ?? ['datagov', 'openbudget']).filter(s => allowed.includes(s)));
    if (!want.size) throw new HttpError(400, 'Не вибрано жодного джерела');
    if (running) throw new HttpError(409, 'Вже виконується інше оновлення, зачекайте');
    const job = { id: crypto.randomUUID(), katottg: rec.katottg, status: 'running', log: [], started: new Date().toISOString() };
    jobs.set(job.id, job);
    running = job;
    const log = line => { job.log.push(String(line)); };
    (async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idm-fetch-'));
      try {
        const cw = path.join(tmp, 'crosswalk.csv');
        writeCsv(cw, [{
          katottg: rec.katottg, hromada: rec.hromada, oblast: rec.oblast,
          edrpou: rec.ids.edrpou ?? '', budget_code: rec.ids.budget_code ?? '', datagov_org: rec.ids.datagov_org ?? '',
          X_POP: rec.context.X_POP ?? '', X_TYPE: rec.context.X_TYPE ?? '', X_MDT: rec.context.X_MDT ?? '',
        }]);
        const skip = new Set(allowed.filter(s => !want.has(s)));
        const rows = await collect(cw, { year: Number(y) || undefined, cacheDir: path.join(ds.dir, 'cache'), skip, log });
        const target = path.join(ds.dir, 'open_data.csv');
        const existing = fs.existsSync(target) ? readCsv(target) : [];
        const byId = new Map(existing.map(r => [r.katottg, r]));
        for (const r of rows) {
          const clean = Object.fromEntries(Object.entries(r).filter(([, v]) => !(v === '' || v === null || v === undefined || Number.isNaN(v))));
          byId.set(r.katottg, { ...(byId.get(r.katottg) ?? {}), ...clean });
        }
        writeCsv(target, [...byId.values()]);
        log(`Збережено: ${target}`);
        job.status = 'done';
      } catch (e) {
        log(`Помилка: ${e.message}`);
        job.status = 'error';
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
        job.finished = new Date().toISOString();
        running = null;
      }
    })();
    return job;
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const q = url.searchParams;

    // звіт про цифрову зрілість громади: друкована сторінка A4
    if (parts[0] === 'report' && parts.length === 2 && req.method === 'GET') {
      if (!ID_RE.test(parts[1])) throw new HttpError(400, 'Некоректний код громади');
      const st = await ds.load(cfg);
      if (!st.byId.has(parts[1])) throw new HttpError(404, `Громаду ${parts[1]} не знайдено`);
      return send(res, 200, reportHtml(reportData(cfg, st, parts[1])), 'text/html; charset=utf-8');
    }
    if (parts[0] !== 'api') return serveStatic(url.pathname, res);
    if (req.method === 'GET' && parts[1] === 'meta' && parts.length === 2) return send(res, 200, await meta());

    if (parts[1] === 'jobs' && parts.length === 3 && req.method === 'GET') {
      const job = jobs.get(parts[2]);
      if (!job) throw new HttpError(404, 'Завдання не знайдено');
      return send(res, 200, job);
    }

    if (parts[1] === 'validation' && parts.length === 2 && req.method === 'GET') {
      const st = await ds.load(cfg);
      if (validationCache.state !== st) {
        const nbFile = path.join(WEB_DIR, 'data', 'hromadas_neighbours.json');
        const nb = fs.existsSync(nbFile) ? JSON.parse(fs.readFileSync(nbFile, 'utf8')) : null;
        Object.assign(validationCache, { state: st, value: validation(st.records, nb) });
      }
      return send(res, 200, validationCache.value);
    }

    if (parts[1] === 'quality' && parts.length === 2 && req.method === 'GET') return send(res, 200, qualitySummary(cfg, (await ds.load(cfg)).records));

    if (parts[1] === 'export' && parts.length === 2 && req.method === 'POST') {
      let t;
      try { t = JSON.parse((await readBody(req, 20 * 1024 * 1024)).toString('utf8')); } catch { throw new HttpError(400, 'Некоректний JSON'); }
      if (!Array.isArray(t?.header) || !Array.isArray(t?.rows)) throw new HttpError(400, 'Потрібні поля header і rows');
      const name = String(t.name || 'export').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
      const buf = await xlsxBuffer([{ name: t.sheet || 'Громади', header: t.header, rows: t.rows }, ...(t.notes ? [{ name: 'Довідка', header: ['Поле', 'Опис'], rows: t.notes }] : []),
        { name: 'Кодова книга', header: CODEBOOK_HEADER, rows: codebookRows(cfg) }]);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`,
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    if (parts[1] === 'codebook' && parts.length === 2 && req.method === 'GET') {
      const xlsx = q.get('format') === 'xlsx';
      const body = xlsx ? await xlsxBuffer([{ name: 'Кодова книга', header: CODEBOOK_HEADER, rows: codebookRows(cfg) }]) : csvText(CODEBOOK_HEADER, codebookRows(cfg));
      res.writeHead(200, {
        'Content-Type': xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="codebook.${xlsx ? 'xlsx' : 'csv'}"`, 'Cache-Control': 'no-store',
      });
      return res.end(body);
    }

    if (parts[1] === 'snapshot' && parts.length === 2 && req.method === 'POST') {
      const st = await ds.load(cfg);
      const snap = await makeSnapshot({ cfg, state: st, dataDir: ds.dir, version: PKG.version, configDir: CONFIG_DIR });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="snapshot_${snap.id}.xlsx"`,
        'X-Snapshot-Dir': encodeURIComponent(path.relative(process.cwd(), snap.dir) || snap.dir),
        'Cache-Control': 'no-store',
      });
      return res.end(snap.buffer);
    }

    if (parts[1] !== 'hromadas') throw new HttpError(404, 'Невідомий запит');

    if (parts.length === 2 && req.method === 'GET') {
      const st = await ds.load(cfg);
      return send(res, 200, { updated: st.updated ?? null, sensitivity: st.sensitivity ?? null, items: st.records.map(summary) });
    }

    const id = parts[2];
    if (parts.length === 3 && req.method === 'GET') {
      const { st, rec } = await findRecord(ds, id);
      // група порівняння для рекомендацій: громади того самого типу в тій самій області
      const peers = st.records.filter(r => r.oblast === rec.oblast && r.context.X_TYPE === rec.context.X_TYPE);
      // «схожі громади»: той самий тип і розмір в області; якщо таких мало — той самий тип і розмір у країні
      const sg = similarGroup(st.records, rec);
      const similar = sg?.items ?? [], similarScope = sg?.scope ?? null;
      return send(res, 200, { ...rec, oblast_median: oblastMedians(cfg, st.records, rec.oblast), total: st.records.length,
        peer_median: { type: rec.context.X_TYPE, ...oblastMedians(cfg, peers, rec.oblast) },
        country_median: countryMedians(st),
        similar: similarScope ? {
          scope: similarScope, type: rec.context.X_TYPE, size: rec.context.X_SIZE, front: sg.front, n: similar.length,
          median_IDM_OD: medianOf(similar.map(r => r.IDM_OD)),
          medians: groupMedians(cfg, similar),
          better: similar.filter(r => Number.isFinite(r.IDM_OD) && r.IDM_OD > rec.IDM_OD).length,
          items: similar.filter(r => Number.isFinite(r.IDM_OD)).sort((a, b) => b.IDM_OD - a.IDM_OD).slice(0, 8).map(summary),
        } : null,
        oblast_total: st.records.filter(r => r.oblast === rec.oblast).length });
    }

    if (parts[3] === 'template' && req.method === 'GET') {
      const { rec } = await findRecord(ds, id);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idm-tpl-'));
      try {
        const f = path.join(tmp, 'anketa.xlsx');
        await writeTemplate(cfg, f, rec.katottg, rec.hromada);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="anketa_${rec.katottg}.xlsx"`,
        });
        return res.end(fs.readFileSync(f));
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }

    if (parts[3] === 'survey' && req.method === 'POST') {
      const { rec } = await findRecord(ds, id);
      const body = await readBody(req);
      if (!body.length) throw new HttpError(400, 'Порожній файл');
      const dir = path.join(ds.dir, 'surveys');
      fs.mkdirSync(dir, { recursive: true });
      const tmpFile = path.join(dir, `.upload_${crypto.randomUUID()}.xlsx`);
      fs.writeFileSync(tmpFile, body);
      try {
        const [parsed] = await readFilled([tmpFile]).catch(e => { throw new HttpError(400, `Не вдалося прочитати анкету: ${e.message}`); });
        if (parsed.katottg !== rec.katottg) throw new HttpError(400, `Анкета належить громаді ${parsed.katottg}, а не ${rec.katottg}`);
        const filled = cfg.indicators.filter(i => i.source !== 'OD' && Number.isFinite(parsed[i.code])).length;
        fs.renameSync(tmpFile, path.join(dir, `anketa_${rec.katottg}.xlsx`));
        return send(res, 200, { ok: true, filled, total: cfg.indicators.filter(i => i.source !== 'OD').length });
      } finally { fs.rmSync(tmpFile, { force: true }); }
    }

    if (parts[3] === 'fetch' && req.method === 'POST') {
      const { rec } = await findRecord(ds, id);
      let opts = {};
      try { opts = JSON.parse((await readBody(req, 10000)).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Некоректний JSON'); }
      return send(res, 202, await fetchJob(ds, rec, opts));
    }

    throw new HttpError(404, 'Невідомий запит');
  }

  function serveStatic(pathname, res) {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const file = path.resolve(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return send(res, 404, 'Не знайдено', 'text/plain; charset=utf-8');
    }
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] ?? 'application/octet-stream');
  }

  const handler = async (req, res) => {
    try {
      await route(req, res);
    } catch (e) {
      if (!res.headersSent) send(res, e.status ?? 500, { error: e.message });
      else res.end();
    }
  };
  handler.dataset = ds;
  handler.jobs = jobs;
  return handler;
}

export function startServer({ port = 8080, host = '127.0.0.1', ...opts } = {}) {
  const server = http.createServer(createApp(opts));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
