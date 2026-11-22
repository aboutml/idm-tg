// Експорт і контроль якості даних платформи: таблиці CSV/XLSX, зведення якості, знімок даних із маніфестом.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { csvText } from './csv.js';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const brief = r => ({ katottg: r.katottg, hromada: r.hromada, oblast: r.oblast, X_WAR: r.context?.X_WAR ?? null });
const quantile = (xs, p) => {
  const v = xs.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * p, lo = Math.floor(i);
  return v[lo] + (v[Math.ceil(i)] - v[lo]) * (i - lo);
};
const countBy = (rows, f) => rows.reduce((m, r) => { const k = f(r) ?? 'немає'; m[k] = (m[k] ?? 0) + 1; return m; }, {});

/** Пороги аномалій, які варто перевірити вручну. */
export const ANOMALY = { o3High: 50, o3SmallN: 30, c4ZeroMinTenders: 500 };

/**
 * Зведення якості даних за записами платформи: зіставлення з data.gov.ua і Prozorro,
 * покриття Prozorro, відсутні поля, аномалії.
 */
export function qualitySummary(cfg, records) {
  const od = cfg.indicators.filter(i => i.source === 'OD').map(i => i.code);
  const cov = records.map(r => r.prozorro?.coverage).filter(isNum);
  const fields = [
    ...od.map(c => ({ key: c, label: cfg.indicators.find(i => i.code === c).short_name ?? c, get: r => r.raw[c] })),
    { key: 'X_POP', label: 'Населення', get: r => r.context.X_POP },
    { key: 'X_REV_PC', label: 'Доходи на мешканця', get: r => r.context.X_REV_PC },
    { key: 'revenues', label: 'Доходи бюджету', get: r => r.context.revenues },
    { key: 'X_WAR', label: 'Статус території', get: r => r.context.X_WAR },
    { key: 'budget_code', label: 'Код бюджету', get: r => r.ids.budget_code },
  ];
  return {
    total: records.length,
    surveys: records.filter(r => r.has_survey).length,
    war: (() => {
      const w = records.find(r => r.context?.X_WAR_source);
      return w ? { source: w.context.X_WAR_source, date: w.context.X_WAR_date, counts: countBy(records, r => r.context.X_WAR) } : null;
    })(),
    od_coverage: countBy(records, r => (isNum(r.od_coverage) ? String(r.od_coverage) : '0')),
    datagov: {
      counts: countBy(records, r => r.datagov.match),
      none: records.filter(r => r.datagov.match === 'none').map(brief),
      ambiguous: records.filter(r => r.datagov.match === 'ambiguous').map(brief),
    },
    prozorro: {
      counts: countBy(records, r => r.prozorro?.match),
      none: records.filter(r => r.prozorro?.match === 'none').map(brief),
      ambiguous: records.filter(r => r.prozorro?.match === 'ambiguous').map(brief),
      no_tenders: records.filter(r => r.prozorro?.match && r.prozorro.match !== 'none' && r.prozorro.match !== 'ambiguous' && !isNum(r.raw.O3)).map(r => ({ ...brief(r), n_index: r.prozorro.n_index })),
      coverage: cov.length ? {
        n: cov.length, min: Math.min(...cov), p10: quantile(cov, 0.1), median: quantile(cov, 0.5), p90: quantile(cov, 0.9), max: Math.max(...cov),
        full: cov.filter(c => c >= 1).length, ge20: cov.filter(c => c >= 0.2).length,
      } : null,
      provisional: cov.some(c => c < 1),
    },
    missing: fields.map(f => ({ key: f.key, label: f.label, missing: records.filter(r => !isNum(f.get(r)) && !(typeof f.get(r) === 'string' && f.get(r))).length })),
    anomalies: {
      o3_high: records.filter(r => r.raw.O3 > ANOMALY.o3High)
        .map(r => ({ ...brief(r), O3: r.raw.O3, n: r.prozorro?.n, coverage: r.prozorro?.coverage, small_sample: !(r.prozorro?.n >= ANOMALY.o3SmallN) }))
        .sort((a, b) => b.O3 - a.O3),
      c4_zero: records.filter(r => r.raw.C4 === 0 && r.prozorro?.n_index >= ANOMALY.c4ZeroMinTenders)
        .map(r => ({ ...brief(r), n: r.prozorro?.n, n_index: r.prozorro.n_index, coverage: r.prozorro?.coverage }))
        .sort((a, b) => b.n_index - a.n_index),
    },
  };
}

/** Книга Excel з кількох аркушів: [{ name, header, rows }] → Buffer. */
export async function xlsxBuffer(sheets) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ГромадаПульс (IDM_TG)';
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31));
    ws.addRow(sh.header).font = { bold: true };
    for (const r of sh.rows) ws.addRow(r.map(v => (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v)));
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    sh.header.forEach((h, k) => { ws.getColumn(k + 1).width = Math.min(60, Math.max(10, String(h).length + 2)); });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Таблиця скринінгу для знімка: сирі й нормовані значення OD-показників, індекс, ранги, покриття. */
export function screeningTable(cfg, records) {
  const od = cfg.indicators.filter(i => i.source === 'OD').map(i => i.code);
  const header = ['katottg', 'hromada', 'oblast', 'raion', 'X_TYPE', 'X_POP', 'X_SIZE', 'X_REV_PC', 'X_WAR', ...od, ...od.map(c => `n_${c}`), 'IDM_OD', 'od_coverage', 'rank_OD', 'rank_OD_oblast', 'rank_p05', 'rank_p95', 'stability', 'prozorro_coverage', 'has_survey', 'IDM', 'IRO', 'level'];
  const rows = records.map(r => [r.katottg, r.hromada, r.oblast, r.raion, r.context.X_TYPE, r.context.X_POP, r.context.X_SIZE, r.context.X_REV_PC, r.context.X_WAR, ...od.map(c => r.raw[c]), ...od.map(c => r.norm[c]),
    r.IDM_OD, r.od_coverage, r.rank.IDM_OD, r.rank.IDM_OD_oblast, r.sensitivity?.rank_p05 ?? null, r.sensitivity?.rank_p95 ?? null, r.sensitivity?.stability ?? null,
    r.prozorro?.coverage ?? null, r.has_survey ? 1 : 0, r.IDM, r.IRO, r.level]);
  return { header, rows };
}

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Знімок даних для відтворюваності: папка <dataDir>/snapshots/<мітка>/ з screening.csv, копіями вхідних файлів
 * і manifest.json (дата, версія програми, SHA-256 входів, покриття Prozorro), а також одна книга XLSX з усім цим.
 */
export async function makeSnapshot({ cfg, state, dataDir, version, configDir, now = new Date() }) {
  const stamp = now.toISOString().replace(/[:]/g, '-').replace(/\.\d+Z$/, 'Z');
  const dir = path.join(dataDir, 'snapshots', stamp);
  fs.mkdirSync(dir, { recursive: true });
  const inputs = [...state.files.crosswalk, ...state.files.openData, ...state.files.surveys];
  const configs = configDir ? ['indicators.yaml', 'model.yaml'].map(f => path.join(configDir, f)).filter(f => fs.existsSync(f)) : [];
  for (const f of [...inputs, ...configs]) fs.copyFileSync(f, path.join(dir, path.basename(f)));
  const scr = screeningTable(cfg, state.records);
  fs.writeFileSync(path.join(dir, 'screening.csv'), csvText(scr.header, scr.rows));
  fs.writeFileSync(path.join(dir, 'codebook.csv'), csvText(CODEBOOK_HEADER, codebookRows(cfg)));
  const q = qualitySummary(cfg, state.records);
  const manifest = {
    created: now.toISOString(), tool: 'ГромадаПульс / idm-tg', version, data_updated: state.updated ?? null,
    hromadas: state.records.length, with_IDM_OD: state.records.filter(r => isNum(r.IDM_OD)).length, surveys: q.surveys,
    sensitivity: state.sensitivity ?? null,
    prozorro: q.prozorro.coverage ? { provisional: q.prozorro.provisional, ...q.prozorro.coverage } : null,
    inputs: [...inputs, ...configs].map(f => ({ file: path.basename(f), sha256: sha256(f), bytes: fs.statSync(f).size })),
    outputs: ['screening.csv', 'codebook.csv'].map(f => ({ file: f, sha256: sha256(path.join(dir, f)) })),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${p}${k}.`) : Array.isArray(v) ? [] : [[`${p}${k}`, v]]));
  const buffer = await xlsxBuffer([
    { name: 'Маніфест', header: ['Поле', 'Значення'], rows: [...flat(manifest), ...manifest.inputs.map(i => [`input: ${i.file}`, i.sha256])] },
    { name: 'Скринінг', ...scr },
    { name: 'Кодова книга', header: CODEBOOK_HEADER, rows: codebookRows(cfg) },
  ]);
  fs.writeFileSync(path.join(dir, `snapshot_${stamp}.xlsx`), buffer);
  return { id: stamp, dir, manifest, buffer };
}

const SRC_NAME = { OD: 'Відкриті дані', SA: 'Анкета самооцінки', CS: 'Опитування мешканців' };
const gpText = i => (Array.isArray(i.goalposts) ? i.goalposts.map(v => (v === 'p90' ? '90-й перцентиль серед громад' : v)).join(' … ') : '');

/**
 * Кодова книга набору даних: стовпець, назва, що показує, одиниця, джерело, як рахується.
 * Генерується з config/indicators.yaml, тож завжди відповідає поточній методиці.
 */
export function codebook(cfg) {
  const g = cfg.glossary ?? {};
  const row = (column, name, plain, unit, source, how) => ({ column, name, plain: plain ?? '', unit: unit ?? '', source: source ?? '', how: how ?? '' });
  const ind = cfg.indicators.map(i => row(i.code, `${i.short_name ?? i.name}${i.index === false ? ' (контекст, не входить до індексу)' : ''}`, i.plain ?? i.definition, i.unit,
    `${SRC_NAME[i.source] ?? i.source}${i.source_detail ? `: ${i.source_detail}` : ''}${i.source_url ? ` (${i.source_url})` : ''}`,
    `${i.definition ?? ''} Нормування 0–1: ${gpText(i)}${i.transform === 'log1p' ? ', логарифмічна шкала' : ''}; ${i.direction === -1 ? 'менше — краще' : 'більше — краще'}.`));
  const od = cfg.indicators.filter(i => i.source === 'OD');
  return [
    row('katottg', 'Код громади', 'Код територіальної громади за Кодифікатором адміністративно-територіальних одиниць (КАТОТТГ).', 'код', 'Кодифікатор КАТОТТГ (Мінрозвитку)', ''),
    row('hromada', 'Назва громади', '', 'текст', 'Кодифікатор КАТОТТГ', ''),
    row('oblast', 'Область', '', 'текст', 'Кодифікатор КАТОТТГ', ''),
    row('raion', 'Район', '', 'текст', 'Кодифікатор КАТОТТГ', ''),
    row('X_TYPE', g.X_TYPE?.name ?? 'Тип громади', g.X_TYPE?.plain, 'міська / селищна / сільська', 'Кодифікатор КАТОТТГ', ''),
    row('X_SIZE', g.X_SIZE?.name ?? 'Розмір громади', g.X_SIZE?.plain, 'група', 'розрахунок за X_POP', g.X_SIZE?.how),
    ...ind,
    ...od.map(i => row(`n_${i.code}`, `${i.short_name ?? i.name}, нормоване`, `Значення ${i.code} на шкалі 0–1.`, '0–1', 'розрахунок', `(x − min) / (max − min) з обрізанням до 0–1; межі: ${gpText(i)}.`)),
    row('IDM_OD', g.IDM_OD?.name ?? 'Скринінговий індекс', g.IDM_OD?.plain, '0–1', 'розрахунок', g.IDM_OD?.how),
    row('IDM_OD4', 'Скринінговий індекс, 4 показники (попередня версія)', 'Середнє C1, C6, O3, C4 без правила покриття — для порівняння.', '0–1', 'розрахунок', ''),
    row('od_coverage', g.od_coverage?.name ?? 'Повнота відкритих даних', g.od_coverage?.plain, 'частка 0–1', 'розрахунок', g.od_coverage?.how),
    row('rank_OD', 'Місце в країні', 'Місце громади за скринінговим індексом серед усіх громад з індексом (1 — найвище).', 'місце', 'розрахунок', 'Однакові значення мають однакове місце.'),
    row('rank_OD_oblast', 'Місце в області', 'Те саме серед громад області.', 'місце', 'розрахунок', ''),
    row('rank_p05', 'Місце: оптимістична межа', 'Нижня межа 90% інтервалу місця в аналізі чутливості.', 'місце', 'розрахунок', 'Монте-Карло: 500 варіантів ваг OD-показників (розподіл Діріхле навколо рівних ваг) та способу агрегації (арифметичне / геометричне середнє); 5-й перцентиль місця.'),
    row('rank_p95', 'Місце: песимістична межа', 'Верхня межа 90% інтервалу місця в аналізі чутливості.', 'місце', 'розрахунок', '95-й перцентиль місця в тих самих 500 варіантах.'),
    row('stability', 'Стабільність місця', 'Наскільки місце громади залежить від вибору ваг і способу агрегації.', 'категорія', 'розрахунок', 'Ширина інтервалу (p95 − p05) / кількість громад: ≤ 5% — стабільний, ≤ 15% — помірно стабільний, інакше — нестабільний.'),
    row('prozorro_coverage', g.prozorro_coverage?.name ?? 'Вибірка Prozorro', g.prozorro_coverage?.plain, 'частка 0–1', 'Prozorro public API', g.prozorro_coverage?.how),
    row('has_survey', 'Є анкета', 'Чи заповнила громада анкету самооцінки.', '1 / 0', 'анкети самооцінки', ''),
    row('IDM', g.IDM?.name ?? 'IDM_TG', g.IDM?.plain, '0–1', 'розрахунок', g.IDM?.how),
    row('IRO', g.IRO?.name ?? 'IRO', g.IRO?.plain, '0–1', 'розрахунок', g.IRO?.how),
    row('level', g.level?.name ?? 'Рівень зрілості', g.level?.plain, '1–4', 'розрахунок', g.level?.how),
    ...(cfg.context ?? []).filter(c => c.code !== 'X_TYPE' && c.code !== 'X_MDT').map(c => row(c.code, g[c.code]?.name ?? c.name, g[c.code]?.plain ?? 'Контекстна змінна, не входить до індексу.', c.code === 'X_POP' ? 'осіб' : c.code === 'X_REV_PC' ? 'грн' : c.code === 'X_WAR' ? '0 тил · 1 можливі БД · 2 активні БД · 3 окупація' : '', g[c.code]?.how ?? (SRC_NAME[c.source] ?? c.source), 'Не входить до індексу.')),
  ];
}
export const CODEBOOK_HEADER = ['Стовпець', 'Назва', 'Що показує', 'Одиниця', 'Джерело', 'Як рахується'];
export const codebookRows = cfg => codebook(cfg).map(r => [r.column, r.name, r.plain, r.unit, r.source, r.how]);
