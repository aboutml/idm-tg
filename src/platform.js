// Шар даних платформи: збирає перелік громад і всі наявні дані про кожну з них.
//
// Набір даних — це папка з файлами:
//   crosswalk*.csv   — перелік громад (katottg, hromada, oblast, raion, edrpou, budget_code, …)
//   open_data*.csv   — зібрані відкриті дані (команда fetch)
//   surveys/*.xlsx   — заповнені анкети самооцінки (для демо — anketa_*.xlsx у самій папці)
// Перелік громад = усі громади з таблиць відповідностей; відкриті дані й анкети приєднуються за
// кодом КАТОТТГ. Індекси рахуються щоразу заново ядром моделі, тому завжди відповідають даним.
// Відсутнє значення лишається null («немає даних») і ніколи не підміняється нулем.
import fs from 'node:fs';
import path from 'node:path';
import { num, readCsv } from './csv.js';
import { compute, computeOpenDataScreening, quantile, rankDesc, resolveGoalposts, round } from './model.js';
import { readFilled } from './selfassessment.js';
import { screeningSensitivity } from './sensitivity.js';
import { sizeBand } from './validation.js';

export const ROADMAP = {
  ORG: 'Призначити CDTO з окремими повноваженнями, затвердити програму цифрової трансформації з фінансуванням, '
    + 'організувати навчання персоналу та переглянути інформаційні картки послуг щодо вимог паперових довідок.',
  TECH: 'Розширити доступ до державних реєстрів, перевести внутрішній документообіг на КЕП, запровадити '
    + 'позамайданчикове резервне копіювання з тестуванням відновлення та базовий набір кіберзахисту (MFA, план реагування).',
  COLLAB: 'Оприлюднювати й оновлювати відкриті дані, запровадити е-петиції, громадський бюджет і консультації, '
    + 'оформити угоди з волонтерськими та civic tech ініціативами з верифікацією учасників.',
  RES: "Забезпечити ЦНАП автономним живленням і резервним зв'язком, розвивати мобільні та асистовані канали, "
    + 'вести журнал інцидентів і регулярно вимірювати довіру та задоволеність мешканців.',
};

const CROSSWALK_FIELDS = ['edrpou', 'budget_code', 'datagov_org'];
const CONTEXT_FIELDS = ['X_POP', 'X_POP_date', 'X_TYPE', 'X_WAR', 'X_WAR_date', 'X_WAR_source', 'X_REV_PC', 'X_MDT', 'revenues'];
const TEXT_CONTEXT = new Set(['X_TYPE', 'X_POP_date', 'X_WAR_date', 'X_WAR_source']);
const OD_CODES = ['C1', 'C6', 'O3', 'C4', 'O6', 'T6'];
export const SCREENING4 = ['C1', 'C6', 'O3', 'C4'];
const SCALAR = ['IDM_OD', 'od_coverage', 'IDM', 'IRO', 'level'];

const val = v => (v === undefined || v === null || v === '' || (typeof v === 'number' && Number.isNaN(v)) ? null : v);
const numOrNull = v => { const n = num(v); return Number.isFinite(n) ? n : null; };

/** Об'єднує рядки кількох таблиць за katottg; непорожні значення пізніших таблиць мають перевагу. */
export function mergeByKey(tables) {
  const out = new Map();
  for (const rows of tables) {
    for (const r of rows) {
      const k = String(r.katottg ?? '').trim();
      if (!k) continue;
      const prev = out.get(k) ?? { katottg: k };
      for (const [c, v] of Object.entries(r)) if (val(v) !== null) prev[c] = typeof v === 'string' ? v.trim() : v;
      out.set(k, prev);
    }
  }
  return out;
}

const median = xs => quantile(xs, 0.5);

/** Ранги за спаданням усередині груп (область). */
function groupRanks(records, field) {
  const groups = new Map();
  for (const r of records) {
    const g = r.oblast || '';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const out = new Map();
  for (const rows of groups.values()) {
    const ranks = rankDesc(rows.map(r => r[field] ?? NaN));
    rows.forEach((r, k) => out.set(r.katottg, Number.isFinite(ranks[k]) ? ranks[k] : null));
  }
  return out;
}

/**
 * Збирає записи громад: { crosswalk, openData, surveys } → масив записів із сирими та нормованими
 * значеннями індикаторів, субіндексами, IDM, IRO, IDM-OD, рангами та контекстом.
 */
export function buildRecords(cfg, { crosswalk = [], openData = [], surveys = [] }) {
  const base = mergeByKey([crosswalk]);
  const od = mergeByKey([openData]);
  const sv = mergeByKey([surveys]);
  // громади, яких немає в таблиці відповідностей, але є в даних, теж показуємо
  for (const k of [...od.keys(), ...sv.keys()]) if (!base.has(k)) base.set(k, { katottg: k, ...(od.get(k) ?? {}), ...(sv.get(k) ?? {}) });

  const keys = [...base.keys()];
  const merged = keys.map(k => ({ ...base.get(k), ...(od.get(k) ?? {}), ...(sv.get(k) ?? {}) }));
  const odRows = keys.map(k => od.get(k) ?? { katottg: k });

  // межі p90 калібруються за всіма громадами з відкритими даними
  const goalposts = resolveGoalposts(cfg, [...od.values()]);
  const screening = computeOpenDataScreening(cfg, odRows, goalposts);
  // попередня версія скринінгу (4 показники: C1, C6, O3, C4) — для порівняння з розширеною
  const screening4 = computeOpenDataScreening(cfg, odRows, goalposts, SCREENING4.filter(c => cfg.indicators.some(i => i.code === c)));
  const full = compute(cfg, merged, { goalposts });

  const records = merged.map((m, k) => {
    const s = screening[k], f = full[k];
    const hasSurvey = sv.has(m.katottg);
    const raw = {}, norm = {};
    for (const ind of cfg.indicators) {
      raw[ind.code] = numOrNull(m[ind.code]);
      norm[ind.code] = null;
    }
    // нормовані значення: OD — зі скринінгу (без анкети), решта — з повного розрахунку
    const z = normalizeOne(cfg, m, goalposts);
    for (const c of Object.keys(norm)) norm[c] = z[c];
    const rec = {
      katottg: m.katottg,
      hromada: m.hromada ?? '',
      oblast: m.oblast ?? '',
      raion: m.raion ?? '',
      has_open_data: od.has(m.katottg),
      has_survey: hasSurvey,
      year: numOrNull(m.year),
      raw, norm,
      IDM_OD: numOrNull(s.IDM_OD),
      IDM_OD4: numOrNull(screening4[k].IDM_OD),
      od_coverage: numOrNull(s.od_coverage),
      od_insufficient: !!s.od_insufficient,
      // частка завантажених документів Prozorro; <1 — O3/C4 попередні (оцінка за випадковою вибіркою закупівель)
      prozorro_coverage: numOrNull(m.prozorro_coverage),
      IDM: numOrNull(f.IDM),
      IRO: numOrNull(f.IRO),
      level: numOrNull(f.level),
      level_name: hasSurvey ? f.level_name : 'немає анкети',
      typology: hasSurvey ? f.typology : 'н/д',
      weakest_subindex: hasSurvey ? f.weakest_subindex || null : null,
      subindices: Object.fromEntries(Object.keys(cfg.subindices).map(sub => [sub, {
        score: numOrNull(f[`S_${sub}`]), coverage: numOrNull(f[`cov_${sub}`]),
      }])),
      context: Object.fromEntries(CONTEXT_FIELDS.map(c => [c, TEXT_CONTEXT.has(c) ? val(m[c]) : numOrNull(m[c])])),
      ids: Object.fromEntries(CROSSWALK_FIELDS.map(c => [c, val(m[c])])),
      prozorro: {
        match: val(m.prozorro_match), coverage: numOrNull(m.prozorro_coverage),
        n: numOrNull(m.prozorro_n), n_index: numOrNull(m.prozorro_n_index), edrpou: val(m.prozorro_edrpou),
      },
      datagov: {
        match: val(m.datagov_match),
        orgs_count: numOrNull(m.datagov_orgs),
        orgs: String(m.datagov_org_names ?? m.datagov_org ?? '').split(';').map(x => x.trim()).filter(Boolean),
      },
    };
    if (!hasSurvey) { // без анкети субіндекси рахуються лише з OD-індикаторів і не є індексом громади
      rec.IDM = null; rec.IRO = null; rec.level = null;
      for (const sub of Object.keys(rec.subindices)) rec.subindices[sub].score = null;
    }
    if (rec.context.X_REV_PC === null && rec.context.revenues !== null && rec.context.X_POP > 0) {
      rec.context.X_REV_PC = Math.round(rec.context.revenues / rec.context.X_POP);
    }
    rec.context.X_SIZE = sizeBand(rec.context.X_POP)?.label ?? null;
    return rec;
  });

  const rankAll = field => {
    const r = rankDesc(records.map(x => x[field] ?? NaN));
    return k => (Number.isFinite(r[k]) ? r[k] : null);
  };
  const rOD = rankAll('IDM_OD'), rIDM = rankAll('IDM');
  const oOD = groupRanks(records, 'IDM_OD'), oIDM = groupRanks(records, 'IDM');
  records.forEach((r, k) => {
    r.rank = { IDM_OD: rOD(k), IDM: rIDM(k), IDM_OD_oblast: oOD.get(r.katottg), IDM_oblast: oIDM.get(r.katottg) };
  });
  return { records, goalposts };
}

/** Нормовані значення одного запису за готовими межами (null — немає даних). */
function normalizeOne(cfg, row, goalposts) {
  const out = {};
  for (const ind of cfg.indicators) {
    const x = num(row[ind.code]);
    if (!Number.isFinite(x)) { out[ind.code] = null; continue; }
    const t = ind.transform === 'log1p' ? Math.log1p(x) : x;
    const [lo, hi] = goalposts[ind.code];
    const v = Math.min(1, Math.max(0, (t - lo) / (hi - lo)));
    out[ind.code] = round(ind.direction === -1 ? 1 - v : v);
  }
  return out;
}

/** Медіани показників серед громад області (для порівняння в профілі). */
export function oblastMedians(cfg, records, oblast) {
  return groupMedians(cfg, records.filter(r => (r.oblast || '') === (oblast || '')));
}

/**
 * «Схожі громади»: той самий тип і розмір; статус території — тил / зони бойових дій / окуповані окремо.
 * Спершу в межах області; якщо таких менше 4 — у країні. Повертає { scope, front, items } або null.
 */
export function similarGroup(records, rec) {
  if (!rec.context.X_SIZE) return null;
  const front = r => (Number.isFinite(r.context.X_WAR) ? (r.context.X_WAR >= 3 ? 2 : r.context.X_WAR > 0 ? 1 : 0) : null);
  const same = r => r.katottg !== rec.katottg && r.context.X_TYPE === rec.context.X_TYPE && r.context.X_SIZE === rec.context.X_SIZE
    && (front(rec) === null || front(r) === front(rec));
  let items = records.filter(r => same(r) && r.oblast === rec.oblast), scope = 'oblast';
  if (items.length < 4) { items = records.filter(same); scope = 'country'; }
  return { scope, front: front(rec), items };
}

/** Медіани показників для довільної групи громад (країна, тип і розмір тощо). */
export function groupMedians(cfg, rows) {
  const pick = f => median(rows.map(f).filter(x => x !== null && x !== undefined));
  const out = { n: rows.length, raw: {}, norm: {}, subindices: {} };
  for (const f of SCALAR) out[f] = numOrNull(pick(r => r[f]));
  for (const ind of cfg.indicators) {
    out.raw[ind.code] = numOrNull(pick(r => r.raw[ind.code]));
    out.norm[ind.code] = numOrNull(pick(r => r.norm[ind.code]));
  }
  for (const sub of Object.keys(cfg.subindices)) out.subindices[sub] = numOrNull(pick(r => r.subindices[sub].score));
  return out;
}

/** Скорочений запис для переліку громад. */
export function summary(r) {
  return {
    katottg: r.katottg, hromada: r.hromada, oblast: r.oblast, raion: r.raion,
    has_open_data: r.has_open_data, has_survey: r.has_survey,
    IDM: r.IDM, IRO: r.IRO, IDM_OD: r.IDM_OD, IDM_OD4: r.IDM_OD4, od_coverage: r.od_coverage, od_insufficient: r.od_insufficient,
    level: r.level, level_name: r.level_name, typology: r.typology,
    X_POP: r.context.X_POP, X_TYPE: r.context.X_TYPE, X_SIZE: r.context.X_SIZE, X_REV_PC: r.context.X_REV_PC, X_WAR: r.context.X_WAR, datagov_match: r.datagov.match,
    prozorro_match: r.prozorro.match, prozorro_coverage: r.prozorro_coverage,
    rank_OD: r.rank.IDM_OD, rank_IDM: r.rank.IDM, rank_OD_oblast: r.rank.IDM_OD_oblast,
    rank_p05: r.sensitivity?.rank_p05 ?? null, rank_p95: r.sensitivity?.rank_p95 ?? null, stability: r.sensitivity?.stability ?? null,
    // значення показників з відкритих даних для додаткових стовпців переліку
    raw: Object.fromEntries(OD_CODES.map(c => [c, r.raw[c] ?? null])),
  };
}

// ---------------------------------------------------------------- файли наборів даних

const listFiles = (dir, re) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).filter(f => re.test(f)).map(f => path.join(dir, f))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs) // новіші файли мають перевагу
  : []);

/** Файли набору даних: таблиця відповідностей, відкриті дані, анкети. */
export function datasetFiles(dir) {
  const surveysDir = path.join(dir, 'surveys');
  return {
    crosswalk: listFiles(dir, /^crosswalk.*\.csv$/i),
    openData: listFiles(dir, /^open_data.*\.csv$/i),
    surveys: [...listFiles(surveysDir, /\.xlsx$/i), ...listFiles(dir, /^anketa_.*\.xlsx$/i)].filter(f => !path.basename(f).startsWith('~$')),
  };
}

const stamp = files => files.map(f => `${f}:${fs.statSync(f).mtimeMs}`).join('|');

/** Набір даних із кешем: перераховується лише тоді, коли змінилися файли. */
export class Dataset {
  constructor(id, label, dir) {
    Object.assign(this, { id, label, dir });
    this.key = null;
    this.state = { records: [], byId: new Map(), errors: [], files: { crosswalk: [], openData: [], surveys: [] } };
  }

  async load(cfg) {
    const files = datasetFiles(this.dir);
    const all = [...files.crosswalk, ...files.openData, ...files.surveys];
    const key = stamp(all);
    if (key === this.key) return this.state;
    const errors = [];
    const read = (list) => list.flatMap(f => { try { return readCsv(f); } catch (e) { errors.push(`${path.basename(f)}: ${e.message}`); return []; } });
    const surveys = [];
    for (const f of files.surveys) {
      try { surveys.push(...await readFilled([f])); } catch (e) { errors.push(`${path.basename(f)}: ${e.message}`); }
    }
    const { records, goalposts } = buildRecords(cfg, { crosswalk: read(files.crosswalk), openData: read(files.openData), surveys });
    const updated = all.length ? new Date(Math.max(...all.map(f => fs.statSync(f).mtimeMs))).toISOString() : null;
    // чутливість рангу IDM-OD до ваг і способу агрегації; перераховується щоразу, коли змінюються файли даних
    // аналіз чутливості лише для громад з індексом (правило покриття)
    const sens = screeningSensitivity(cfg.codes('OD'), records.map(r => (r.IDM_OD === null ? {} : r.norm)), { n: 500, seed: 42 });
    records.forEach((r, k) => { r.sensitivity = sens.table[k]; });
    this.state = { records, byId: new Map(records.map(r => [r.katottg, r])), goalposts, errors, files, updated, sensitivity: sens.summary };
    this.key = key;
    return this.state;
  }
}
