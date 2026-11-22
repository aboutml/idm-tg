// Командний інтерфейс IDM_TG.
//
//   idm-tg buyers --year 2025
//   idm-tg crosswalk --katottg-xlsx kodifikator.xlsx --oblast UA12 --buyers data/buyers.csv
//   idm-tg fetch --crosswalk data/crosswalk.csv --year 2025
//   idm-tg screen --open-data data/open_data.csv
//   idm-tg template --katottg UA12... --name "Назва громади" --out anketa.xlsx
//   idm-tg compute --survey anketa1.xlsx anketa2.xlsx --open-data data/open_data.csv --out results
//   idm-tg ahp --experts experts.yaml
//   idm-tg sensitivity --input results/results.csv
//   idm-tg map --adm3 ukr_admin3.geojson --adm1 ukr_admin1.geojson --crosswalk data/crosswalk.csv
//   idm-tg population --xlsx naselennia.xlsx --crosswalk data/crosswalk.csv
//   idm-tg war --xlsx perelik1.docx --xlsx perelik2.docx --katottg-xlsx kodifikator.xlsx --source "…"
//   idm-tg snapshot [--data data]
//   idm-tg report --katottg UA… [--katottg UA…] [--out data/reports]
//   idm-tg budget-it --crosswalk data/crosswalk.csv --year 2025
//   idm-tg websites --crosswalk data/crosswalk.csv
//   idm-tg serve [--port 8080] [--data data]
import { execFile } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runAhp } from './ahp.js';
import { CONFIG_DIR, loadConfig } from './config.js';
import { readCsv, writeCsv } from './csv.js';
import { compute, computeOpenDataScreening, resolveGoalposts, spearman } from './model.js';
import { writeProfiles } from './report.js';
import { readFilled, writeTemplate } from './selfassessment.js';
import { runSensitivity } from './sensitivity.js';
import { buildCrosswalk, collectOpenData } from './sources/index.js';
import { crawlFeed } from './sources/prozorro.js';
import { CachedClient } from './sources/http.js';
import { startServer } from './server.js';
import { buildMap, neighbours } from './geo.js';
import { makeSnapshot } from './export.js';
import { reportData, reportHtml } from './hromadaReport.js';
import { Dataset } from './platform.js';
import { matchPopulation, readPopulation } from './sources/population.js';
import { WAR_LEVELS, programExpenses, warStatus } from './sources/context.js';
import { auditSite, auditSites, portalSites, websiteScore } from './sources/websites.js';
import { recoverSite } from './sources/siteguess.js';
import { mapLimit } from './sources/http.js';
import { readCodifier, settlementToHromada } from './sources/katottg.js';
import fs from 'node:fs';

const COMMANDS = {
  buyers: {
    help: 'Довідник замовників Prozorro (для пошуку ЄДРПОУ громад)',
    options: { year: { type: 'string' }, out: { type: 'string', default: 'data/buyers.csv' }, cache: { type: 'string', default: 'data/cache' } },
    async run(o) {
      const { buyers } = await crawlFeed(new CachedClient(o.cache), Number(o.year), o.cache);
      writeCsv(o.out, buyers, ['edrpou', 'name', 'locality', 'region', 'n']);
      console.log(`Довідник замовників Prozorro (${buyers.length}) → ${o.out}`);
    },
  },
  crosswalk: {
    help: 'Заготовка таблиці відповідностей КАТОТТГ ↔ ЄДРПОУ ↔ код бюджету',
    options: {
      'katottg-xlsx': { type: 'string' }, oblast: { type: 'string' }, buyers: { type: 'string' }, year: { type: 'string' },
      'include-crimea': { type: 'boolean' }, out: { type: 'string', default: 'data/crosswalk.csv' }, cache: { type: 'string', default: 'data/cache' },
    },
    async run(o) {
      const cw = await buildCrosswalk({
        katottgXlsx: o['katottg-xlsx'], oblast: o.oblast, buyers: o.buyers ? readCsv(o.buyers) : null,
        client: new CachedClient(o.cache), year: o.year ? Number(o.year) : undefined, includeCrimea: o['include-crimea'], log: console.log,
      });
      writeCsv(o.out, cw);
      console.log(`Таблицю відповідностей (${cw.length} громад) збережено: ${o.out}\n`
        + 'Для Prozorro заповніть стовпець edrpou (усі розпорядники через «;»); кандидати ЄДРПОУ — у edrpou_candidates.');
    },
  },
  fetch: {
    help: 'Зібрати відкриті дані з державних реєстрів',
    options: {
      crosswalk: { type: 'string' }, out: { type: 'string', default: 'data/open_data.csv' }, year: { type: 'string' },
      'war-xlsx': { type: 'string', multiple: true }, 'katottg-xlsx': { type: 'string' },
      skip: { type: 'string', multiple: true }, cache: { type: 'string', default: 'data/cache' },
      'prozorro-workers': { type: 'string' }, 'prozorro-seed': { type: 'string' }, 'prozorro-cache-only': { type: 'boolean' },
    },
    async run(o) {
      const pz = {};
      if (o['prozorro-workers']) pz.workers = Number(o['prozorro-workers']);
      if (o['prozorro-seed']) pz.seed = Number(o['prozorro-seed']);
      if (o['prozorro-cache-only']) pz.cacheOnly = true;
      const rows = await collectOpenData(o.crosswalk, {
        year: o.year ? Number(o.year) : undefined, cacheDir: o.cache, warXlsx: o['war-xlsx'],
        katottgXlsx: o['katottg-xlsx'], skip: new Set(o.skip ?? []), prozorro: pz,
      });
      writeCsv(o.out, rows);
      console.log(`Зібрано відкриті дані для ${rows.length} громад → ${o.out}`);
    },
  },
  screen: {
    help: 'Розрахувати скринінговий індекс IDM-OD',
    options: { 'open-data': { type: 'string' }, out: { type: 'string', default: 'results/screening.csv' } },
    async run(o) {
      const cfg = loadConfig();
      const data = readCsv(o['open-data']);
      const res = computeOpenDataScreening(cfg, data);
      const keep = ['hromada', 'oblast', 'X_POP', 'X_WAR', 'X_MDT'];
      const rows = res.map((r, k) => ({ katottg: r.katottg, ...Object.fromEntries(keep.filter(c => c in data[k]).map(c => [c, data[k][c]])), ...r }))
        .sort((a, b) => (Number.isFinite(b.IDM_OD) ? b.IDM_OD : -1) - (Number.isFinite(a.IDM_OD) ? a.IDM_OD : -1));
      writeCsv(o.out, rows);
      console.table(rows.slice(0, 15).map(r => ({ katottg: r.katottg, hromada: r.hromada, IDM_OD: r.IDM_OD, coverage: r.od_coverage, rank: r.rank_OD })));
      const mdt = rows.map(r => Number(r.X_MDT));
      if (mdt.filter(Number.isFinite).length >= 10) {
        console.log(`Кореляція Спірмена IDM-OD з Індексом Мінцифри: ${spearman(rows.map(r => r.IDM_OD), mdt).toFixed(3)}`);
      }
      console.log(`Результати: ${o.out}`);
    },
  },
  template: {
    help: 'Створити анкету самооцінки (Excel)',
    options: { out: { type: 'string', default: 'anketa.xlsx' }, katottg: { type: 'string', default: '' }, name: { type: 'string', default: '' } },
    async run(o) {
      await writeTemplate(loadConfig(), o.out, o.katottg, o.name);
      console.log(`Анкету збережено: ${o.out}`);
    },
  },
  compute: {
    help: 'Розрахувати повний індекс за анкетами (+ відкриті дані)',
    options: { survey: { type: 'string', multiple: true }, 'open-data': { type: 'string' }, out: { type: 'string', default: 'results' } },
    async run(o, positionals) {
      const cfg = loadConfig();
      const survey = await readFilled([...(o.survey ?? []), ...positionals]);
      let data = survey, goalposts;
      if (o['open-data']) {
        const od = readCsv(o['open-data']);
        goalposts = resolveGoalposts(cfg, od); // межі p90 — за всіма громадами, а не лише за тими, що заповнили анкету
        const byKey = new Map(od.map(r => [r.katottg, r]));
        data = survey.map(s => ({ ...(byKey.get(s.katottg) ?? {}), ...s }));
      }
      const res = compute(cfg, data, { goalposts });
      writeCsv(path.join(o.out, 'results.csv'), data.map((d, k) => ({ ...d, ...res[k] })));
      writeProfiles(cfg, data, res, path.join(o.out, 'profiles'), goalposts);
      console.table(res.map(r => ({ katottg: r.katottg, IDM: r.IDM, IRO: r.IRO, level: r.level_name, weakest: r.weakest_subindex, type: r.typology })));
      console.log(`Результати: ${path.join(o.out, 'results.csv')}; профілі громад: ${path.join(o.out, 'profiles')}`);
    },
  },
  ahp: {
    help: 'Ваги субіндексів методом аналізу ієрархій',
    options: { experts: { type: 'string' }, 'cr-limit': { type: 'string', default: '0.1' } },
    async run(o) {
      console.log(JSON.stringify(runAhp(o.experts, Number(o['cr-limit'])), null, 2));
      console.log('\nДля використання ваг занесіть group_weights у config/model.yaml → subindex_weights');
    },
  },
  sensitivity: {
    help: 'Аналіз чутливості (Монте-Карло)',
    options: { input: { type: 'string' }, out: { type: 'string', default: 'results/sensitivity.csv' }, runs: { type: 'string', default: '1000' }, seed: { type: 'string', default: '42' } },
    async run(o) {
      const { table, summary } = runSensitivity(loadConfig(), readCsv(o.input), { n: Number(o.runs), seed: Number(o.seed) });
      writeCsv(o.out, table);
      console.log(JSON.stringify(summary, null, 2));
    },
  },
  report: {
    help: 'Звіт про цифрову зрілість громади (HTML для друку в PDF) → data/reports/',
    options: { katottg: { type: 'string', multiple: true }, data: { type: 'string', default: 'data' }, out: { type: 'string', default: 'data/reports' } },
    async run(o) {
      if (!o.katottg?.length) throw new Error('вкажіть --katottg (можна кілька разів)');
      const cfg = loadConfig();
      const state = await new Dataset('real', 'Реальні дані', o.data).load(cfg);
      fs.mkdirSync(o.out, { recursive: true });
      for (const k of o.katottg) {
        const d = reportData(cfg, state, k);
        const f = path.join(o.out, `zvit_${k}.html`);
        fs.writeFileSync(f, reportHtml(d));
        console.log(`${d.hromada.name}: ${f} (кроків ${d.steps.length}, лідерів ${d.leaders.length + d.oblast_leaders.length})`);
      }
      console.log('Відкрийте файл у браузері й виберіть Друк → Зберегти як PDF.');
    },
  },
  snapshot: {
    help: 'Знімок даних для статті → data/snapshots/<дата>/ (входи, скринінг, кодова книга, manifest.json, XLSX)',
    options: { data: { type: 'string', default: 'data' } },
    async run(o) {
      const cfg = loadConfig();
      const state = await new Dataset('real', 'Реальні дані', o.data).load(cfg);
      const pkg = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, '..', 'package.json'), 'utf8'));
      const snap = await makeSnapshot({ cfg, state, dataDir: o.data, version: pkg.version, configDir: CONFIG_DIR });
      console.log(`Знімок даних: ${snap.dir} (громад ${snap.manifest.hromadas}, файлів ${snap.manifest.inputs.length + snap.manifest.outputs.length + 1})`);
    },
  },
  'budget-it': {
    help: 'Видатки на інформатизацію (OpenBudget, КПК 7520 і 7530) → data/open_data_budget.csv',
    options: { crosswalk: { type: 'string', default: 'data/crosswalk.csv' }, year: { type: 'string', default: '2025' }, cache: { type: 'string', default: 'data/cache' },
      out: { type: 'string', default: 'data/open_data_budget.csv' }, workers: { type: 'string', default: '4' } },
    async run(o) {
      const cw = readCsv(o.crosswalk).filter(r => String(r.budget_code ?? '').trim());
      const client = new CachedClient(o.cache);
      let done = 0, empty = 0;
      const rows = (await mapLimit(cw, Number(o.workers), async r => {
        let e = null;
        try { e = await programExpenses(client, r.budget_code.trim(), o.year); } catch (err) { console.log(`  ${r.katottg} ${r.hromada}: ${err.message}`); }
        if (++done % 100 === 0) console.log(`  бюджети: ${done} з ${cw.length}`);
        if (!e || !(e.total > 0)) { empty++; return null; }
        return { katottg: r.katottg, O6: Math.round((100 * e.it / e.total) * 10000) / 10000, it_spend: Math.round(e.it), it_spend_7520: Math.round(e.it7520),
          it_spend_7530: Math.round(e.it7530), expenses: Math.round(e.total), expenses_period: e.period };
      })).filter(Boolean);
      writeCsv(o.out, rows, ['katottg', 'O6', 'it_spend', 'it_spend_7520', 'it_spend_7530', 'expenses', 'expenses_period']);
      console.log(`Видатки на інформатизацію: ${rows.length} з ${cw.length} бюджетів (без даних ${empty}); з ненульовими — ${rows.filter(r => r.it_spend > 0).length} → ${o.out}`);
    },
  },
  websites: {
    help: 'Офіційні сайти громад (портал «Децентралізація») і їх перевірка → data/open_data_web.csv',
    options: { crosswalk: { type: 'string', default: 'data/crosswalk.csv' }, cache: { type: 'string', default: 'data/cache' },
      out: { type: 'string', default: 'data/open_data_web.csv' }, workers: { type: 'string', default: '6' }, recheck: { type: 'boolean' }, recover: { type: 'boolean' } },
    async run(o) {
      const cw = readCsv(o.crosswalk);
      // --recheck: повторна перевірка лише недоступних сайтів (мережеві збої, сон комп'ютера) з наявного файлу
      const prev = o.recheck && fs.existsSync(o.out) ? new Map(readCsv(o.out).map(r => [r.katottg, r])) : null;
      const sites = prev ? new Map([...prev].map(([k, r]) => [k, { url: r.web_url || null }])) : await portalSites(new CachedClient(o.cache), {});
      const now = new Date();
      const list = cw.map(r => ({ katottg: r.katottg, hromada: r.hromada, url: sites.get(r.katottg)?.url ?? null }));
      console.log(`  адреси: у порталі є ${list.filter(x => sites.has(x.katottg)).length} громад, з посиланням на сайт ${list.filter(x => x.url).length}`);
      const todo = prev ? list.filter(x => x.url && prev.get(x.katottg)?.web_reachable !== '1' && prev.get(x.katottg)?.web_error !== 'robots.txt забороняє обхід') : list;
      if (prev) console.log(`  повторна перевірка: ${todo.length} недоступних сайтів`);
      const audited = (await auditSites(todo, { workers: Number(o.workers), now }));
      if (prev) {
        const fresh = new Map(audited.map(x => [x.katottg, x]));
        audited.length = 0;
        for (const x of list) audited.push(fresh.get(x.katottg) ?? { ...x, keep: prev.get(x.katottg) });
      }
      const rows = audited.map(x => {
        if (x.keep) return { ...x.keep, T6: x.keep.T6_dead0 !== undefined && x.keep.T6_dead0 !== '' ? x.keep.T6_dead0 : x.keep.T6 };
        const a = x.audit;
        return { katottg: x.katottg, T6: a ? websiteScore(a) : '', web_url: x.url ?? '', web_url_source: x.url ? 'decentralization.gov.ua' : '',
          web_reachable: a ? Number(a.reachable) : '', web_https: a ? Number(a.https) : '', web_gov_ua: a ? Number(a.gov_ua) : '', web_viewport: a ? Number(a.viewport) : '',
          web_fresh_days: a?.fresh_days ?? '', web_open_data: a ? Number(a.open_data) : '', web_cnap: a ? Number(a.cnap) : '', web_documents: a ? Number(a.documents) : '',
          web_edem: a ? Number(a.edem) : '', web_error: a?.error ?? '', web_checked: now.toISOString().slice(0, 10) };
      });
      // --recover: для недоступних і відсутніх адрес шукаємо актуальний сайт серед типових доменів gov.ua
      // і приймаємо його лише за збігом назви громади на сторінці
      if (o.recover) {
        const lost = rows.filter(r => String(r.web_reachable) !== '1' && r.web_error !== 'robots.txt забороняє обхід');
        console.log(`  пошук актуальних адрес для ${lost.length} громад`);
        let found = 0, k = 0;
        await mapLimit(lost, Number(o.workers), async r => {
          const h = cw.find(x => x.katottg === r.katottg)?.hromada;
          const url = h ? await recoverSite(h, { ua: 'idm-tg/0.1 (research; digital maturity index of Ukrainian hromadas)' }) : null;
          if (++k % 100 === 0) console.log(`  перевірено ${k} з ${lost.length}, знайдено ${found}`);
          if (!url) return;
          const a = await auditSite(url, { now });
          if (!a.reachable) return;
          found++;
          Object.assign(r, { T6: websiteScore(a), web_url: url, web_url_source: 'відновлено: домен gov.ua, назву громади перевірено на сторінці', web_reachable: 1,
            web_https: Number(a.https), web_gov_ua: Number(a.gov_ua), web_viewport: Number(a.viewport), web_fresh_days: a.fresh_days ?? '',
            web_open_data: Number(a.open_data), web_cnap: Number(a.cnap), web_documents: Number(a.documents), web_edem: Number(a.edem), web_error: '' });
        });
        console.log(`  відновлено адрес: ${found}`);
      }
      // T6 за замовчуванням (варіант b): недоступна адреса — немає даних (портал міг застаріти); T6_dead0 — варіант a, недоступна = 0
      for (const r of rows) {
        const dead = String(r.web_url) && String(r.web_reachable) === '0';
        r.T6_dead0 = r.web_url ? (dead ? 0 : r.T6) : '';
        if (dead) r.T6 = '';
        r.web_dead = dead ? 1 : 0;
      }
      writeCsv(o.out, rows);
      const ok = rows.filter(r => String(r.web_reachable) === '1').length;
      console.log(`Сайти: адреса є в ${rows.filter(r => r.web_url).length} з ${cw.length}, доступні ${ok}, HTTPS ${rows.filter(r => String(r.web_https) === '1').length}, gov.ua ${rows.filter(r => String(r.web_gov_ua) === '1').length}, недоступні ${rows.filter(r => r.web_dead).length} → ${o.out}`);
    },
  },
  war: {
    help: 'Статус території з Переліку територій бойових дій та ТОТ → data/crosswalk_war.csv',
    options: {
      xlsx: { type: 'string', multiple: true }, 'katottg-xlsx': { type: 'string' }, crosswalk: { type: 'string', default: 'data/crosswalk.csv' },
      source: { type: 'string', default: '' }, date: { type: 'string', default: '' }, out: { type: 'string', default: 'data/crosswalk_war.csv' },
    },
    async run(o) {
      if (!o.xlsx?.length || !o['katottg-xlsx']) throw new Error('вкажіть --xlsx (файли Переліку) і --katottg-xlsx (кодифікатор)');
      const cw = readCsv(o.crosswalk);
      const status = await warStatus(o.xlsx, settlementToHromada(await readCodifier(o['katottg-xlsx'])));
      const rows = cw.map(h => ({ katottg: h.katottg, X_WAR: status[h.katottg] ?? 0, X_WAR_date: o.date, X_WAR_source: o.source }));
      writeCsv(o.out, rows, ['katottg', 'X_WAR', 'X_WAR_date', 'X_WAR_source']);
      const counts = Object.fromEntries(Object.entries(WAR_LEVELS).map(([k, l]) => [l, rows.filter(r => r.X_WAR === Number(k)).length]));
      console.log(`Статус території для ${rows.length} громад → ${o.out}: ${Object.entries(counts).map(([l, n]) => `${l} ${n}`).join(', ')}`);
    },
  },
  population: {
    help: 'Населення громад (Держстат, data.gov.ua) → data/crosswalk_population.csv',
    options: { xlsx: { type: 'string' }, crosswalk: { type: 'string', default: 'data/crosswalk.csv' }, out: { type: 'string', default: 'data/crosswalk_population.csv' } },
    async run(o) {
      if (!o.xlsx) throw new Error('вкажіть --xlsx (файл Держстату «Чисельність наявного населення … по територіальних громадах»)');
      const cw = readCsv(o.crosswalk);
      const m = matchPopulation(await readPopulation(o.xlsx), cw);
      writeCsv(o.out, m.rows, ['katottg', 'X_POP', 'X_POP_date', 'X_POP_match']);
      console.log(`Населення: ${m.rows.length} з ${cw.length} громад (за кодом ${m.byCode}, за назвою ${m.byName}) → ${o.out}`);
      if (m.leftovers.length) console.log(`Без населення: ${m.leftovers.map(h => `${h.katottg} ${h.hromada} (${h.oblast})`).join('; ')}`);
    },
  },
  map: {
    help: 'Підготувати межі громад для мапи платформи (web/data/hromadas_map.json)',
    options: {
      adm3: { type: 'string' }, adm1: { type: 'string' }, crosswalk: { type: 'string', default: 'data/crosswalk.csv' },
      out: { type: 'string', default: 'web/data/hromadas_map.json' }, width: { type: 'string', default: '3000' }, tol: { type: 'string', default: '0.5' },
    },
    async run(o) {
      if (!o.adm3 || !o.adm1) throw new Error('вкажіть --adm3 і --adm1 (GeoJSON з набору OCHA/HDX cod-ab-ukr)');
      const adm3 = JSON.parse(fs.readFileSync(o.adm3, 'utf8')), adm1 = JSON.parse(fs.readFileSync(o.adm1, 'utf8'));
      const cw = readCsv(o.crosswalk);
      const p = adm3.features[0]?.properties ?? {};
      const { map, join } = buildMap(adm3, adm1, cw, {
        width: Number(o.width), tol: Number(o.tol),
        source: {
          name: 'OCHA/HDX — Ukraine: Subnational Administrative Boundaries (cod-ab-ukr), дані ДНВП «Картографія»',
          url: 'https://data.humdata.org/dataset/cod-ab-ukr', license: 'CC BY-IGO', valid_on: p.valid_on ?? '', version: p.version ?? '',
        },
      });
      fs.mkdirSync(path.dirname(o.out), { recursive: true });
      fs.writeFileSync(o.out, JSON.stringify(map));
      // сусідство громад для просторової автокореляції (Moran's I) на сторінці «Методика»
      const nb = neighbours(join.byKatottg);
      const nbFile = path.join(path.dirname(o.out), 'hromadas_neighbours.json');
      fs.writeFileSync(nbFile, JSON.stringify(nb));
      const isolated = Object.values(nb).filter(v => !v.length).length;
      console.log(`Сусідство: ${Object.values(nb).reduce((a, v) => a + v.length, 0) / 2} пар, без сусідів ${isolated} → ${nbFile}`);
      console.log(`Межі: ${join.byKatottg.size} з ${cw.length} громад (за кодом ${join.byCode}, за назвою ${join.byName}); `
        + `файл ${o.out}: ${(fs.statSync(o.out).size / 1e6).toFixed(2)} МБ`);
      if (join.leftovers.length) console.log(`Без меж: ${join.leftovers.map(h => `${h.katottg} ${h.hromada} (${h.oblast})`).join('; ')}`);
      console.log(`Полігонів без громади в переліку: ${join.unused.length}`);
    },
  },
  serve: {
    help: 'Вебплатформа: перегляд громад у браузері',
    options: {
      port: { type: 'string', default: '8080' }, data: { type: 'string', default: 'data' },
      year: { type: 'string' }, 'no-open': { type: 'boolean' },
    },
    async run(o) {
      const server = await startServer({
        port: Number(o.port), dataDir: o.data, ...(o.year ? { year: Number(o.year) } : {}),
      }).catch(e => {
        if (e.code === 'EADDRINUSE') throw new Error(`порт ${o.port} зайнятий. Можливо, платформа вже працює: http://localhost:${o.port}/ (або вкажіть --port 8081)`);
        throw e;
      });
      const url = `http://localhost:${server.address().port}/`;
      console.log(`Платформа IDM_TG: ${url}\nДані: ${path.resolve(o.data)}\nЗупинити: Ctrl+C`);
      if (!o['no-open']) {
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
        execFile(opener, [url], () => {});
      }
    },
  },
};

function usage() {
  console.log('Індекс соціотехнічної цифрової зрілості та стійкості ТГ (IDM_TG)\n\nКоманди:');
  for (const [name, c] of Object.entries(COMMANDS)) console.log(`  ${name.padEnd(12)} ${c.help}`);
  console.log('\nДовідка до команди: idm-tg <команда> --help');
}

export async function main(argv = process.argv.slice(2)) {
  const [name, ...rest] = argv;
  const cmd = COMMANDS[name];
  if (!cmd) { usage(); process.exitCode = name ? 1 : 0; return; }
  const { values, positionals } = parseArgs({ args: rest, options: { ...cmd.options, help: { type: 'boolean' } }, allowPositionals: true });
  if (values.help) {
    console.log(`idm-tg ${name}: ${cmd.help}\n`);
    for (const [k, v] of Object.entries(cmd.options)) console.log(`  --${k}${v.default ? ` (за замовчуванням ${v.default})` : ''}`);
    return;
  }
  await cmd.run(values, positionals);
}
