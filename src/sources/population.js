// Чисельність наявного населення громад (Держстат, оцінка на 1 січня; data.gov.ua, набір
// «Чисельність наявного населення (за оцінкою) по регіонах, районах, територіальних громадах та населених пунктах»).
//
// Рядки файлу: [назва, код КАТОТТГ, чисельність]. Громада — рядок «<Назва> ТГ, усього» з кодом громади.
import { bareName } from '../geo.js';
import { readSheets } from './katottg.js';

// у файлі трапляються варіанти «ТГ,  усього», «ТГ,усього», «ОТГ, усього»
const OBLAST_RE = /^(.+?) область,\s*усього$/;
const HROMADA_RE = /^(.+?)\s+О?ТГ\s*,\s*усього$/;

/** Розбирає рядки файлу Держстату: { byCode: Map(КАТОТТГ → осіб), byName: Map('назва|область' → [код]) }. */
export function parsePopulation(rows) {
  const byCode = new Map(), byName = new Map();
  let oblast = '';
  for (const [name = '', code = '', value = ''] of rows) {
    const o = OBLAST_RE.exec(name.trim());
    if (o) { oblast = o[1]; continue; }
    const h = HROMADA_RE.exec(name.trim());
    if (!h || !/^\d+$/.test(String(value).trim())) continue;
    const n = Number(value);
    if (/^UA\d{17}$/.test(code)) byCode.set(code, n);
    const key = `${bareName(h[1])}|${oblast}`;
    byName.set(key, [...(byName.get(key) ?? []), { code, n }]);
  }
  return { byCode, byName };
}

/** Зіставляє громади з населенням: за кодом КАТОТТГ, інакше — за назвою в межах області (лише однозначні). */
export function matchPopulation(pop, hromadas) {
  let byCode = 0, byName = 0;
  const out = [], leftovers = [];
  for (const h of hromadas) {
    let n = pop.byCode.get(h.katottg), how = 'code';
    if (n === undefined) {
      const c = pop.byName.get(`${bareName(h.hromada)}|${String(h.oblast ?? '').trim()}`);
      if (c?.length === 1) { n = c[0].n; how = 'name'; }
    }
    if (n === undefined) { leftovers.push(h); continue; }
    if (how === 'code') byCode++; else byName++;
    out.push({ katottg: h.katottg, X_POP: n, X_POP_date: '2022-01-01', X_POP_match: how });
  }
  return { rows: out, byCode, byName, leftovers };
}

export async function readPopulation(file) {
  return parsePopulation(await readSheets(file));
}
