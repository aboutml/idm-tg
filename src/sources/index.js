// Збір відкритих даних про громади та таблиця відповідностей ідентифікаторів.
//
// Таблиця відповідностей (crosswalk.csv) пов'язує код громади з ідентифікаторами в реєстрах:
//   katottg      — код громади за КАТОТТГ (UA…)
//   hromada      — назва
//   oblast       — область
//   edrpou       — коди ЄДРПОУ розпорядників ТГ через «;» (рада, виконком, управління, ЦНАП…)
//   budget_code  — 10-значний код бюджету ТГ (openbudget.gov.ua → профіль бюджету показує КАТОТТГ)
//   datagov_org  — (необов'язково) ідентифікатори організацій на data.gov.ua через «;»; замінюють автоматичне зіставлення за назвою
//   X_POP, X_TYPE, X_MDT — (необов'язково) населення, тип громади, бал в Індексі Мінцифри
import path from 'node:path';
import { num, readCsv } from '../csv.js';
import * as context from './context.js';
import * as datagov from './datagov.js';
import * as dictionaries from './dictionaries.js';
import { CachedClient, mapLimit } from './http.js';
import * as katottg from './katottg.js';
import * as prozorro from './prozorro.js';

export const split = v => String(v ?? '').split(';').map(x => x.trim()).filter(x => x && x.toLowerCase() !== 'nan');

/** Основа назви громади для пошуку («Вінницька» → «Вінниц»). */
export const nameStem = name => String(name ?? '').trim().split(/\s+/)[0].replace(/(ська|цька|зька|ька|а)$/, '');

/** Кандидати ЄДРПОУ: замовники, у назві яких є основа назви громади та «рад(а/и)», з тієї ж області. */
export function suggestEdrpou(hromada, oblast, buyers, top = 5) {
  const stem = nameStem(hromada);
  if (stem.length < 3) return '';
  const region = String(oblast ?? '').split(/\s+/)[0].slice(0, 6);
  return buyers
    .filter(b => (b.name ?? '').includes(stem) && (b.name ?? '').includes('рад') && (!region || (b.region ?? '').includes(region)))
    .sort((a, b) => num(b.n) - num(a.n))
    .slice(0, top)
    .map(b => `${b.edrpou}: ${b.name}`)
    .join(' | ');
}

/**
 * Таблиця відповідностей для всіх громад. Перелік береться з XLSX Кодифікатора Мінрозвитку (katottgXlsx)
 * або, якщо файл не передано, з довідника КАТОТТГ OpenBudget. Коди бюджетів і тип громади
 * заповнюються з довідника місцевих бюджетів OpenBudget; кандидати ЄДРПОУ — з довідника замовників Prozorro.
 * Тимчасово окупований Крим (UA01, UA85) за замовчуванням не включається: громад там не утворено.
 */
export async function buildCrosswalk({ katottgXlsx, oblast, buyers, client, year = new Date().getFullYear() - 1, includeCrimea = false, log = () => {} } = {}) {
  const cod = katottgXlsx ? await katottg.readCodifier(katottgXlsx) : await dictionaries.codifier(client);
  let h = katottg.hromadas(cod, oblast);
  // попередні назви перейменованих громад (з копії Кодифікатора в OpenBudget) — для пошуку на data.gov.ua
  const oldNames = {};
  if (katottgXlsx && client) {
    try {
      for (const r of katottg.hromadas(await dictionaries.codifier(client), oblast)) oldNames[r.katottg] = r.hromada;
    } catch { /* довідник недоступний — без попередніх назв */ }
  }
  if (!includeCrimea) h = h.filter(r => !/^UA(01|85)/.test(r.oblast_code));
  log(`Кодифікатор (${katottgXlsx ? 'XLSX Мінрозвитку' : 'довідник OpenBudget'}): ${h.length} громад`);
  let codes = {};
  if (client) {
    try {
      codes = dictionaries.budgetCodes(await dictionaries.budgets(client), h.map(r => r.katottg), year);
      log(`OpenBudget: коди бюджетів знайдено для ${Object.keys(codes).length} з ${h.length} громад`);
    } catch (e) {
      log(`OpenBudget: довідник бюджетів недоступний (${e.message}); budget_code треба заповнити вручну`);
    }
  }
  return h.map(r => {
    const b = codes[r.katottg];
    return {
      ...r, hromada: b?.type ? `${r.hromada} ${b.type}` : r.hromada,
      hromada_old: oldNames[r.katottg] && oldNames[r.katottg] !== r.hromada ? oldNames[r.katottg] : '',
      edrpou: '', budget_code: b?.budget_code ?? '', datagov_org: '', X_POP: '', X_TYPE: b?.type ?? '', X_MDT: '',
      ...(buyers?.length ? { edrpou_candidates: suggestEdrpou(r.hromada, r.oblast, buyers) } : {}),
    };
  });
}

export async function collectOpenData(crosswalkPath, {
  year = new Date().getFullYear() - 1, cacheDir = 'data/cache', warXlsx, katottgXlsx, skip = new Set(),
  log = console.log, client, prozorro: pz = {},
} = {}) {
  const cw = readCsv(crosswalkPath);
  client = client ?? new CachedClient(cacheDir);
  const out = new Map(cw.map(r => [r.katottg, {
    katottg: r.katottg, hromada: r.hromada ?? '', oblast: r.oblast ?? '',
    X_POP: num(r.X_POP), X_TYPE: r.X_TYPE ?? '', X_MDT: num(r.X_MDT),
  }]));
  if (!skip.has('prozorro')) {
    log(`Prozorro: стрічка закупівель від 1 січня ${year} року…`);
    const { index, buyers } = await prozorro.crawlFeed(client, year, cacheDir, { log });
    // розпорядники громади: ЄДРПОУ з таблиці відповідностей або автоматично — за назвою ради серед замовників
    const edrpouToH = {};
    const counts = {};
    for (const r of cw) {
      const manual = split(r.edrpou);
      let m = manual.length ? { status: 'manual', edrpou: manual } : prozorro.matchBuyers(buyers, r.hromada, r.oblast, datagov.councilPatterns);
      if (m.status === 'none' && String(r.hromada_old ?? '').trim()) {
        m = prozorro.matchBuyers(buyers, `${r.hromada_old} ${r.X_TYPE ?? ''}`.trim(), r.oblast, datagov.councilPatterns);
      }
      const rec = out.get(r.katottg);
      rec.prozorro_match = m.status;
      rec.prozorro_edrpou = m.edrpou.join(';');
      counts[m.status] = (counts[m.status] ?? 0) + 1;
      for (const e of m.edrpou) edrpouToH[e] = r.katottg;
    }
    log(`  розпорядники громад: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    const ids = index.filter(t => edrpouToH[t.edrpou]).map(t => t.id); // індекс уже містить лише закупівлі року
    log(`  завантаження ${ids.length} закупівель розпорядників громад…`);
    const tenders = await prozorro.fetchTenders(client, ids, { log, cacheFile: path.join(cacheDir, `prozorro_tenders_${year}.jsonl`), ...pz });
    for (const [h, v] of Object.entries(prozorro.indicators(tenders, edrpouToH, year))) Object.assign(out.get(h), v);
    // покриття: частка завантажених документів серед усіх закупівель розпорядників громади (<1 — O3/C4 попередні, за вибіркою)
    const nIndex = {}, nFetched = {};
    for (const t of index) { const h = edrpouToH[t.edrpou]; if (h) nIndex[h] = (nIndex[h] ?? 0) + 1; }
    for (const t of tenders) { const h = edrpouToH[String(t.procuringEntity?.identifier?.id ?? '')]; if (h) nFetched[h] = (nFetched[h] ?? 0) + 1; }
    for (const [h, n] of Object.entries(nIndex)) {
      const rec = out.get(h);
      rec.prozorro_n_index = n;
      rec.prozorro_coverage = Math.round(((nFetched[h] ?? 0) / n) * 10000) / 10000;
    }
    log(`  покриття документами: ${tenders.length} з ${ids.length} (${(100 * tenders.length / Math.max(ids.length, 1)).toFixed(1)}%)`);
  }

  if (!skip.has('datagov')) {
    log('data.gov.ua: зіставлення організацій за назвою ради…');
    const orgs = await datagov.organizations(client, { log });
    const orgMap = {};
    for (const r of cw) {
      const manual = split(r.datagov_org);
      let m = manual.length ? { status: 'manual', orgs: manual, candidates: [] } : datagov.matchHromada(orgs, r.hromada, r.oblast);
      // перейменовані громади: на порталі організації можуть мати попередню назву
      if (m.status === 'none' && String(r.hromada_old ?? '').trim()) m = datagov.matchHromada(orgs, `${r.hromada_old} ${r.X_TYPE ?? ''}`.trim(), r.oblast);
      out.get(r.katottg).datagov_match = m.status;
      if (m.orgs.length) out.get(r.katottg).datagov_org_names = m.orgs.join(';');
      if (m.orgs.length) orgMap[r.katottg] = m.orgs;
      if (m.status === 'ambiguous') log(`  ${r.katottg} ${r.hromada}: однойменні ради без регіону, впишіть datagov_org вручну: ${m.candidates.join(' | ')}`);
      else if (m.status === 'auto') log(`  ${r.katottg} ${r.hromada}: ${m.orgs.join('; ')}${m.candidates.length ? ` (відкинуто без регіону: ${m.candidates.join(' | ')})` : ''}`);
    }
    log(`  знайдено організації для ${Object.keys(orgMap).length} з ${cw.length} громад`);
    const ind = await datagov.indicators(client, orgMap, year);
    for (const [h, rec] of out) {
      if (ind[h]) Object.assign(rec, ind[h]);
      // ради немає на національному порталі — це справжній нуль; за неоднозначності значення лишається порожнім
      else if (rec.datagov_match === 'none') Object.assign(rec, { C1: 0, C6: 0, datagov_orgs: 0 });
    }
  }

  if (!skip.has('openbudget')) {
    const withCode = cw.filter(r => String(r.budget_code ?? '').trim());
    if (withCode.length) log('OpenBudget: доходи бюджетів…');
    let done = 0;
    await mapLimit(withCode, 4, async r => { // 4 паралельні запити: відповіді великі (~0,5 МБ), сервер повільний
      try {
        const rev = await context.revenues(client, r.budget_code.trim(), year);
        const rec = out.get(r.katottg);
        rec.revenues = rev;
        if (Number.isFinite(rec.X_POP) && rec.X_POP > 0) rec.X_REV_PC = Math.round(rev / rec.X_POP);
      } catch (e) {
        log(`  ${r.katottg}: ${e.message}`);
      }
      if (++done % 100 === 0) log(`  OpenBudget: ${done} з ${withCode.length}`);
    });
  }

  if (warXlsx?.length && katottgXlsx) {
    const smap = katottg.settlementToHromada(await katottg.readCodifier(katottgXlsx));
    const ws = await context.warStatus(warXlsx, smap);
    for (const [h, rec] of out) rec.X_WAR = ws[h] ?? 0;
  }

  for (const rec of out.values()) rec.year = year;
  return [...out.values()];
}
