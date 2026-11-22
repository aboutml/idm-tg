// Звіт про цифрову зрілість громади (3–5 сторінок A4) для пілотної роботи з громадами.
// reportData — структуровані дані звіту (тестуються окремо), reportHtml — самодостатня HTML-сторінка
// з друкованими стилями (Друк → Зберегти як PDF). Використовується сервером (/report/<КАТОТТГ>) і командою `report`.
import { groupMedians, similarGroup } from './platform.js';
import { WAR_LEVELS } from './sources/context.js';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (v, d = 2) => (isNum(v) ? v.toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fInt = v => (isNum(v) ? Math.round(v).toLocaleString('uk-UA') : '—');
const pct = v => (isNum(v) ? `${Math.round(v * 100)}%` : '—');
const SMALL_N = 30;
// узгодження одиниць із числом: 1 набір, 2 набори, 5 наборів
const UNIT_FORMS = { 'наборів': ['набір', 'набори', 'наборів'], 'реєстрів': ['реєстр', 'реєстри', 'реєстрів'], 'днів': ['день', 'дні', 'днів'] };
function unitPlural(unit, v) {
  const f = UNIT_FORMS[unit];
  if (!f) return unit || '';
  const n = Math.abs(Math.round(v)) % 100, b = n % 10;
  return n > 10 && n < 20 ? f[2] : b === 1 ? f[0] : b >= 2 && b <= 4 ? f[1] : f[2];
}
const STAB_N = { 'стабільний': 'стабільне', 'помірно стабільний': 'помірно стабільне', 'нестабільний': 'нестабільне' };

/** Фактичне значення індикатора з одиницею. */
export function fmtValue(ind, v) {
  if (!isNum(v)) return null;
  if (ind.type === 'binary') return v ? 'так' : 'ні';
  if (ind.type === 'percent') return `${v.toLocaleString('uk-UA', { maximumFractionDigits: 2 })}%`;
  if (ind.type === 'count') return `${fInt(v)} ${unitPlural(ind.unit, v)}`.trim();
  return v.toLocaleString('uk-UA', { maximumFractionDigits: 2 });
}

/** Чому немає значення OD-показника. */
export function missingReason(rec, code) {
  if (code === 'O6') return 'немає даних про видатки в OpenBudget';
  if (code === 'T6') return 'на порталі «Децентралізація» немає посилання на сайт громади';
  if (code === 'C1' || code === 'C6') {
    if (rec.datagov.match === 'none') return 'раду не знайдено на data.gov.ua';
    if (rec.datagov.match === 'ambiguous') return 'кілька однойменних рад на data.gov.ua — потрібне ручне зіставлення';
    return 'дані data.gov.ua не зібрано';
  }
  if (rec.prozorro?.match === 'none') return 'раду не знайдено серед замовників Prozorro';
  if (rec.prozorro?.match === 'ambiguous') return 'неоднозначне зіставлення замовника в Prozorro';
  if (isNum(rec.prozorro?.coverage)) return rec.prozorro.n_index ? 'у завантаженій вибірці ще немає завершених закупівель' : 'немає закупівель за рік';
  return 'дані Prozorro не зібрано';
}

const below = (v, xs) => {
  const a = xs.filter(isNum);
  return isNum(v) && a.length > 1 ? a.filter(x => x < v).length / (a.length - 1) : null;
};

function interpret(ind, z, peer, gpHi) {
  if (!isNum(z)) return null;
  const cmp = !isNum(peer) ? '' : z > peer + 0.05 ? 'вище за медіану схожих громад' : z < peer - 0.05 ? 'нижче за медіану схожих громад' : 'на рівні медіани схожих громад';
  const toGoal = 1 - z;
  const goal = toGoal <= 0.05 ? 'показник уже на рівні цілі' : `до цілі бракує ${nf(toGoal)} за шкалою 0–1${gpHi ? ` (ціль — ${gpHi})` : ''}`;
  return `${cmp ? `${cmp[0].toUpperCase()}${cmp.slice(1)}; ` : ''}${goal}.`;
}

/** Структуровані дані звіту для громади. */
export function reportData(cfg, state, katottg, { now = new Date() } = {}) {
  const records = state.records;
  const rec = records.find(r => r.katottg === katottg);
  if (!rec) throw new Error(`Громаду ${katottg} не знайдено`);
  const od = cfg.indicators.filter(i => i.source === 'OD');
  const sg = similarGroup(records, rec);
  const similar = sg?.items ?? [];
  const oblastRows = records.filter(r => r.oblast === rec.oblast);
  const med = { similar: groupMedians(cfg, similar), oblast: groupMedians(cfg, oblastRows), country: groupMedians(cfg, records) };
  const gp = state.goalposts ?? {};
  const withOD = arr => arr.filter(r => isNum(r.IDM_OD));

  const indicators = od.map(i => {
    const z = rec.norm[i.code], raw = rec.raw[i.code];
    const hi = Array.isArray(gp[i.code]) ? gp[i.code][1] : null;
    const goalTxt = isNum(hi) ? fmtValue(i, i.transform === 'log1p' ? Math.expm1(hi) : hi) : null;
    return {
      code: i.code, name: i.short_name || i.name, plain: i.plain || i.definition, why: i.why, unit: i.unit,
      raw, value: fmtValue(i, raw), z, peer: med.similar.norm[i.code], oblast: med.oblast.norm[i.code], country: med.country.norm[i.code],
      peer_raw: fmtValue(i, med.similar.raw[i.code]), deviation: isNum(z) && isNum(med.similar.norm[i.code]) ? z - med.similar.norm[i.code] : null,
      missing: isNum(raw) ? null : missingReason(rec, i.code), provisional: (i.code === 'O3' || i.code === 'C4') && isNum(rec.prozorro?.coverage) && rec.prozorro.coverage < 1,
      interpretation: interpret(i, z, med.similar.norm[i.code], goalTxt), actions: i.actions ?? [], context: i.index === false,
    };
  });

  // пріоритет: відставання від медіани схожих (вага 2) + відстань до цілі; немає даних — високий пріоритет
  const inIndex = new Set(od.filter(i => i.index !== false).map(i => i.code));
  const scored = indicators.filter(x => inIndex.has(x.code)).map(x => ({ ...x, score: !isNum(x.z) ? 1.6 : 2 * Math.max(0, (x.peer ?? 0) - x.z) + (1 - x.z) }))
    // немає даних — пріоритет, лише якщо в схожих громад дані є (інакше показник просто ще не зібрано)
    .filter(x => (!isNum(x.z) ? isNum(x.peer) : x.z < 0.9 || (isNum(x.peer) && x.z < x.peer)));
  scored.sort((a, b) => b.score - a.score);
  const weak = scored.slice(0, 2);
  const strong = indicators.filter(x => inIndex.has(x.code) && isNum(x.z) && (x.z >= 0.75 || (isNum(x.peer) && x.z > x.peer + 0.1))).sort((a, b) => b.z - a.z);

  const steps = [];
  scored.forEach((x, k) => {
    const take = k < 2 ? 2 : 1;
    for (const a of x.actions.slice(0, take)) {
      if (steps.length >= 5) return;
      const target = isNum(x.peer) && isNum(x.z) && x.peer > x.z ? `медіана схожих громад — ${nf(x.peer)}` : 'ціль — 1,00 за шкалою 0–1';
      const repeat = steps.some(st => st.indicator === x.code);
      steps.push({
        what: a, indicator: x.code, indicator_name: x.name,
        why: repeat ? 'Другий крок для того самого показника.' : isNum(x.z) ? `${x.why ?? ''} Зараз ${x.value}${x.provisional ? ' (попередньо)' : ''} — ${nf(x.z)} за шкалою 0–1; ${target}.`.trim()
          : `${x.why ?? ''} Зараз даних немає: ${x.missing}.`.trim(),
      });
    }
  });
  if (steps.length < 3 && !rec.has_survey) {
    steps.push({ what: 'Заповнити анкету самооцінки ГромадаПульс (CDTO громади), щоб отримати повний індекс спроможності, стійкість і рівень зрілості.', indicator: 'IDM', indicator_name: 'Повний індекс', why: 'Відкриті дані охоплюють лише 5 з 24 показників; анкета покаже організаційні й технологічні сторони.' });
  }

  // у кого вчитися: схожі громади, що найкращі саме за слабкими показниками, і лідери за індексом
  const pickBetter = r => indicators.filter(x => isNum(r.norm[x.code]) && (!isNum(x.z) || r.norm[x.code] > x.z + 0.05))
    .map(x => ({ code: x.code, name: x.name, value: fmtValue(cfg.indicators.find(i => i.code === x.code), r.raw[x.code]), z: r.norm[x.code] }));
  const leaderOf = (r, reason) => ({ katottg: r.katottg, hromada: r.hromada, oblast: r.oblast, IDM_OD: r.IDM_OD, rank: r.rank.IDM_OD, reason, better: pickBetter(r) });
  const leaders = [], seen = new Set([rec.katottg]);
  for (const w of scored.filter(x => similar.some(r => isNum(r.norm[x.code]))).slice(0, 2)) {
    const best = withOD(similar).filter(r => isNum(r.norm[w.code])).sort((a, b) => b.norm[w.code] - a.norm[w.code] || b.IDM_OD - a.IDM_OD);
    for (const r of best.slice(0, 2)) if (!seen.has(r.katottg) && leaders.length < 5) { seen.add(r.katottg); leaders.push(leaderOf(r, `найкращі серед схожих за показником «${w.name}»`)); }
  }
  for (const r of withOD(similar).sort((a, b) => b.IDM_OD - a.IDM_OD)) {
    if (leaders.length >= 4) break;
    if (similar.length && leaders.length >= 3 && weak.length) break;
    if (!seen.has(r.katottg)) { seen.add(r.katottg); leaders.push(leaderOf(r, 'лідер за індексом серед схожих громад')); }
  }
  const oblastLeaders = withOD(oblastRows).filter(r => !seen.has(r.katottg)).sort((a, b) => b.IDM_OD - a.IDM_OD).slice(0, 2)
    .map(r => leaderOf(r, `лідер ${rec.oblast} області`));

  const allOD = withOD(records).map(r => r.IDM_OD);
  const pCountry = below(rec.IDM_OD, allOD);
  const peerAll = withOD([...similar, rec]).sort((a, b) => b.IDM_OD - a.IDM_OD);
  const placePeer = isNum(rec.IDM_OD) ? peerAll.findIndex(r => r.katottg === rec.katottg) + 1 : null;
  const level = pCountry === null ? null : pCountry >= 0.75 ? 'високий' : pCountry >= 0.4 ? 'середній' : 'низький';
  const vsPeer = isNum(rec.IDM_OD) && isNum(med.similar.IDM_OD) ? (rec.IDM_OD > med.similar.IDM_OD + 0.02 ? 'вище' : rec.IDM_OD < med.similar.IDM_OD - 0.02 ? 'нижче' : 'на рівні') : null;
  const verdict = !isNum(rec.IDM_OD)
    ? (rec.od_insufficient ? `Скринінговий індекс не порахований: є лише ${Math.round((rec.od_coverage ?? 0) * 5)} з 5 показників з відкритих реєстрів (потрібно щонайменше 3).` : 'Скринінговий індекс для громади не порахований: у відкритих реєстрах бракує даних.')
    : `Рівень цифрової відкритості громади за відкритими даними — ${level}: індекс ${nf(rec.IDM_OD)}, вище, ніж у ${Math.floor(pCountry * 100)}% громад країни${vsPeer ? `, і ${vsPeer === 'на рівні' ? 'на рівні' : vsPeer} медіани схожих громад` : ''}.`;

  const limits = [];
  const cov = rec.prozorro?.coverage;
  if (isNum(cov) && cov < 1) limits.push(`Дані Prozorro попередні: завантажено ${pct(cov)} закупівель громади за рік; частка ІТ (O3) і конкурентні закупівлі (C4) — оцінки за випадковою вибіркою.`);
  if (isNum(rec.prozorro?.n) && rec.prozorro.n < SMALL_N) limits.push(`Мала вибірка закупівель (${rec.prozorro.n}): частки O3 і C4 можуть суттєво змінитися.`);
  if (rec.datagov.match === 'none') limits.push('Раду не знайдено на data.gov.ua: відкриті дані (C1, C6) враховано як 0. Якщо громада публікує дані на порталі під іншою назвою, їх треба зіставити вручну.');
  if (rec.datagov.match === 'ambiguous') limits.push('На data.gov.ua кілька однойменних рад — відкриті дані не враховано до ручного зіставлення.');
  if (rec.prozorro?.match === 'none') limits.push('Розпорядника громади не знайдено серед замовників Prozorro — O3 і C4 відсутні.');
  if (rec.context.X_WAR >= 3) limits.push('Громада (хоча б частково) тимчасово окупована: низькі значення відображають умови окупації, а не управлінські рішення.');
  else if (rec.context.X_WAR >= 1) limits.push(`Громада в зоні ${rec.context.X_WAR === 2 ? 'активних' : 'можливих'} бойових дій — це впливає на закупівлі й публікацію даних.`);
  if (rec.sensitivity?.stability === 'нестабільний') limits.push(`Місце в рейтингу нестабільне: за різних ваг показників — від ${rec.sensitivity.rank_p05}-го до ${rec.sensitivity.rank_p95}-го; порівнюйте за значенням індексу.`);
  if (!rec.has_survey) limits.push('Анкети самооцінки ще немає: скринінговий індекс охоплює лише 5 показників з відкритих даних із 24 у повній методиці.');
  limits.push('Населення — оцінка Держстату на 01.01.2022 (довоєнна).');

  return {
    title: 'Звіт про цифрову зрілість громади',
    generated: now.toISOString(), data_updated: state.updated ?? null, platform: cfg.platform ?? {},
    hromada: {
      katottg: rec.katottg, name: rec.hromada, oblast: rec.oblast, raion: rec.raion, type: rec.context.X_TYPE,
      population: rec.context.X_POP, size: rec.context.X_SIZE, war: rec.context.X_WAR, war_label: isNum(rec.context.X_WAR) ? WAR_LEVELS[rec.context.X_WAR] : null,
      war_source: rec.context.X_WAR_source, revenue_pc: rec.context.X_REV_PC,
    },
    summary: {
      IDM_OD: rec.IDM_OD, od_coverage: rec.od_coverage, verdict,
      rank_country: rec.rank.IDM_OD, total: withOD(records).length, rank_oblast: rec.rank.IDM_OD_oblast, total_oblast: withOD(oblastRows).length,
      rank_peer: placePeer, total_peer: peerAll.length, sensitivity: rec.sensitivity ?? null,
      medians: { similar: med.similar.IDM_OD, oblast: med.oblast.IDM_OD, country: med.country.IDM_OD },
      peer_group: sg ? { scope: sg.scope, n: similar.length, type: rec.context.X_TYPE, size: rec.context.X_SIZE, front: sg.front } : null,
    },
    indicators, strong: strong.map(x => x.code), weak: weak.map(x => x.code), steps, leaders, oblast_leaders: oblastLeaders, limits,
    provisional: isNum(cov) ? cov < 1 : false,
  };
}

const FRONT = { 0: 'тилових', 1: 'прифронтових', 2: 'окупованих' };
const TYPE_PL = { 'міська': 'міських', 'селищна': 'селищних', 'сільська': 'сільських' };

function summaryChart(d) {
  const rows = [
    ['Громада', d.summary.IDM_OD, '#2f6db5'],
    ['Медіана схожих громад', d.summary.medians.similar, '#93b8e3'],
    [`Медіана: ${d.hromada.oblast} обл.`, d.summary.medians.oblast, '#93b8e3'],
    ['Медіана країни', d.summary.medians.country, '#93b8e3'],
  ];
  const W = 640, rowH = 30, labW = 200, H = rows.length * rowH + 22;
  const max = Math.max(0.4, ...rows.map(r => (isNum(r[1]) ? r[1] : 0))) * 1.1;
  const sx = v => labW + (v / max) * (W - labW - 60);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Скринінговий індекс громади порівняно з медіанами">
    ${rows.map(([l, v, c], k) => `<text x="${labW - 10}" y="${k * rowH + 20}" text-anchor="end" class="lbl">${esc(l)}</text>
      ${isNum(v) ? `<rect x="${labW}" y="${k * rowH + 6}" width="${Math.max(2, sx(v) - labW)}" height="18" rx="4" fill="${c}"/>
      <text x="${sx(v) + 6}" y="${k * rowH + 20}" class="val">${nf(v)}</text>` : `<text x="${labW + 4}" y="${k * rowH + 20}" class="val">немає даних</text>`}`).join('')}
    <line x1="${labW}" x2="${labW}" y1="0" y2="${H - 18}" stroke="#d6d9de"/>
    <text x="${labW}" y="${H - 4}" class="ax">0</text><text x="${sx(max / 1.1)}" y="${H - 4}" class="ax" text-anchor="middle">${nf(max / 1.1)}</text></svg>`;
}

const cssStr = t => String(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const zbar = (v, color = '#2f6db5') => (isNum(v) ? `<span class="zb"><i style="width:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%;background:${color}"></i></span>` : '');

/** Самодостатня HTML-сторінка звіту з друкованими стилями A4. */
export function reportHtml(d) {
  const h = d.hromada, s = d.summary, pf = d.platform;
  const date = new Date(d.generated).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' });
  const dataDate = d.data_updated ? new Date(d.data_updated).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
  const pg = s.peer_group;
  const peerName = pg ? `${FRONT[pg.front] ? `${FRONT[pg.front]} ` : ''}${TYPE_PL[pg.type] || ''} громад з населенням ${pg.size}${pg.scope === 'oblast' ? ` у ${String(h.oblast).replace(/ька$/, 'ькій')} області` : ' в Україні'}` : 'схожих громад';
  const byCode = Object.fromEntries(d.indicators.map(x => [x.code, x]));
  const prov = d.provisional ? '<span class="badge warn">попередні дані Prozorro</span>' : '';
  const footer = `${esc(pf.name || 'ГромадаПульс')} · ${esc(h.name)} · ${date}`;

  return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(d.title)}: ${esc(h.name)}</title>
<style>
  @page { size: A4; margin: 16mm 15mm 18mm;
    @bottom-left { content: "${cssStr(footer)}"; font: 8pt system-ui, sans-serif; color: #5f6368; }
    @bottom-right { content: counter(page) " з " counter(pages); font: 8pt system-ui, sans-serif; color: #5f6368; } }
  :root { --accent: #2f6db5; --text: #1f2328; --muted: #5f6368; --border: #e3e2dc; --soft: #f2f2ee; --good: #2f7d32; --bad: #b42318; --warn: #9a6700; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #ecebe6; color: var(--text); font: 10.5pt/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .page { background: #fff; width: 210mm; min-height: 297mm; margin: 12px auto; padding: 16mm 15mm 18mm; box-shadow: 0 2px 10px rgba(0,0,0,.08); position: relative; }
  .page + .page { margin-top: 16px; }
  .run { position: absolute; left: 15mm; right: 15mm; bottom: 8mm; display: flex; justify-content: space-between; font-size: 8pt; color: var(--muted); border-top: 1px solid var(--border); padding-top: 4px; }
  h1 { font-size: 20pt; margin: 0 0 2mm; color: var(--accent); line-height: 1.15; }
  h2 { font-size: 13pt; margin: 7mm 0 3mm; padding-bottom: 1.5mm; border-bottom: 2px solid var(--accent); }
  h3 { font-size: 11pt; margin: 4mm 0 1.5mm; }
  p { margin: 0 0 2.5mm; }
  .kicker { color: var(--muted); text-transform: uppercase; letter-spacing: .06em; font-size: 8.5pt; font-weight: 600; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm 6mm; margin: 4mm 0; font-size: 9.5pt; }
  .meta div b { display: block; font-size: 8pt; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .03em; }
  .verdict { font-size: 12pt; background: #e6effa; border-left: 4px solid var(--accent); padding: 3mm 4mm; border-radius: 0 6px 6px 0; margin: 4mm 0; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin: 3mm 0; }
  .kpi { border: 1px solid var(--border); border-radius: 6px; padding: 2.5mm 3mm; }
  .kpi b { display: block; font-size: 16pt; font-variant-numeric: tabular-nums; }
  .kpi span { font-size: 8.5pt; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; margin: 2mm 0; }
  th, td { text-align: left; padding: 1.8mm 2mm; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { background: var(--soft); font-size: 8pt; color: var(--muted); text-transform: uppercase; letter-spacing: .02em; }
  td.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .zb { display: inline-block; width: 22mm; height: 2.4mm; background: var(--soft); border-radius: 2mm; vertical-align: middle; margin-right: 2mm; overflow: hidden; }
  .zb i { display: block; height: 100%; border-radius: 2mm; }
  .up { color: var(--good); } .down { color: var(--bad); }
  .badge { display: inline-block; font-size: 8pt; font-weight: 600; padding: .4mm 2mm; border-radius: 3mm; background: var(--soft); color: var(--muted); }
  .badge.warn { background: #fbf1dc; color: var(--warn); } .badge.bad { background: #f9e3e0; color: var(--bad); } .badge.good { background: #e3f1e4; color: var(--good); }
  .sw { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm; }
  .sw ul { margin: 0; padding-left: 5mm; } .sw li { margin-bottom: 1.5mm; }
  ol.steps { padding-left: 0; list-style: none; counter-reset: s; margin: 0; }
  ol.steps li { counter-increment: s; border: 1px solid var(--border); border-radius: 6px; padding: 3mm 4mm 3mm 13mm; margin-bottom: 3mm; position: relative; break-inside: avoid; }
  ol.steps li::before { content: counter(s); position: absolute; left: 3.5mm; top: 3mm; width: 6.5mm; height: 6.5mm; border-radius: 50%; background: var(--accent); color: #fff; font-weight: 700; display: flex; align-items: center; justify-content: center; font-size: 9pt; }
  ol.steps .what { font-weight: 600; } ol.steps .why { color: var(--muted); font-size: 9pt; margin-top: 1mm; }
  .leader { border: 1px solid var(--border); border-radius: 6px; padding: 2.5mm 3.5mm; margin-bottom: 2.5mm; break-inside: avoid; }
  .leader .head { display: flex; justify-content: space-between; gap: 4mm; font-weight: 600; }
  .leader .why { font-size: 8.5pt; color: var(--muted); }
  .muted { color: var(--muted); } .small { font-size: 9pt; } .xs { font-size: 8pt; }
  svg text.lbl { font-size: 12px; fill: #1f2328; } svg text.val { font-size: 12px; fill: #1f2328; font-weight: 600; } svg text.ax { font-size: 10px; fill: #5f6368; }
  .toolbar { position: sticky; top: 0; z-index: 5; background: #1f2328; color: #fff; padding: 8px 16px; display: flex; gap: 10px; align-items: center; justify-content: center; font-size: 14px; }
  .toolbar button, .toolbar a { font: inherit; background: #2f6db5; color: #fff; border: 0; border-radius: 6px; padding: 6px 14px; cursor: pointer; text-decoration: none; }
  .toolbar a { background: transparent; border: 1px solid #5f6368; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none; }
    .page { margin: 0; box-shadow: none; width: auto; min-height: auto; padding: 0; break-after: page; }
    .page:last-child { break-after: auto; }
    .run { display: none; }
    .page.leaders { break-before: page; }
  }
</style></head><body>
<div class="toolbar"><span>${esc(d.title)} — ${esc(h.name)}</span><button type="button" onclick="window.print()">Зберегти PDF</button><a href="/#/h/${encodeURIComponent(h.katottg)}">← До профілю</a></div>

<section class="page">
  <div class="kicker">${esc(pf.name || 'ГромадаПульс')} · ${esc(d.title)}</div>
  <h1>${esc(h.name)} територіальна громада</h1>
  <div class="muted">${esc([h.raion && `${h.raion} район`, `${h.oblast} область`].filter(Boolean).join(', '))} ${prov}</div>
  <div class="meta">
    <div><b>Тип громади</b>${esc(h.type || '—')}</div>
    <div><b>Населення (оцінка 01.01.2022)</b>${fInt(h.population)}${h.size ? ` · ${esc(h.size)}` : ''}</div>
    <div><b>Статус території</b>${esc(h.war_label || '—')}</div>
    <div><b>Дата звіту</b>${date}</div>
    <div><b>Дані станом на</b>${dataDate}</div>
    <div><b>Код КАТОТТГ</b>${esc(h.katottg)}</div>
  </div>
  <h2>Підсумок</h2>
  <div class="verdict">${esc(s.verdict)}</div>
  <div class="kpis">
    <div class="kpi"><span>Скринінговий індекс (0–1)</span><b>${nf(s.IDM_OD)}</b><span>повнота даних ${pct(s.od_coverage)}</span></div>
    <div class="kpi"><span>Місце в країні</span><b>${isNum(s.rank_country) ? `${s.rank_country}` : '—'}</b><span>з ${fInt(s.total)} громад</span></div>
    <div class="kpi"><span>Місце в області</span><b>${isNum(s.rank_oblast) ? `${s.rank_oblast}` : '—'}</b><span>з ${fInt(s.total_oblast)}</span></div>
    <div class="kpi"><span>Серед схожих громад</span><b>${isNum(s.rank_peer) ? `${s.rank_peer}` : '—'}</b><span>з ${fInt(s.total_peer)}</span></div>
  </div>
  ${s.sensitivity ? `<p class="small">За різних ваг показників місце в країні змінюється від <b>${s.sensitivity.rank_p05}-го</b> до <b>${s.sensitivity.rank_p95}-го</b> (90% варіантів) — місце <b>${esc(STAB_N[s.sensitivity.stability] || s.sensitivity.stability)}</b>.</p>` : ''}
  <h3>Індекс порівняно з медіанами</h3>
  ${summaryChart(d)}
  <p class="xs muted">Схожі громади — ${esc(peerName)} (${fInt(pg?.n ?? 0)}). Скринінговий індекс рахується лише з відкритих реєстрів: відкриті дані на data.gov.ua та закупівлі в Prozorro.</p>
  <h3>Коротко</h3>
  <p class="small"><b>Сильні сторони:</b> ${d.strong.length ? d.strong.map(c => esc(byCode[c].name)).join(', ') : 'немає показників помітно вище за схожі громади'}.
    <b>Що покращити:</b> ${d.weak.length ? d.weak.map(c => esc(byCode[c].name)).join(', ') : 'суттєвих відставань немає'}.</p>
  <div class="run"><span>${footer}</span><span>1</span></div>
</section>

<section class="page">
  <h2>Показники: сильні та слабкі сторони</h2>
  <table><thead><tr><th>Показник</th><th class="n">Значення</th><th>Шкала 0–1</th><th class="n">Медіана схожих</th><th class="n">Медіана області</th><th class="n">Відхилення</th></tr></thead><tbody>
  ${d.indicators.map(x => `<tr><td><b>${esc(x.name)}</b> <span class="xs muted">${esc(x.code)}${x.context ? ' · контекст, не входить до індексу' : ''}</span><div class="xs muted">${esc(x.plain)}</div></td>
    <td class="n">${x.value ? esc(x.value) : '<span class="muted">немає</span>'}${x.provisional ? '<div class="xs" style="color:var(--warn)">попередньо</div>' : ''}</td>
    <td>${zbar(x.z)}${nf(x.z)}</td><td class="n">${nf(x.peer)}</td><td class="n">${nf(x.oblast)}</td>
    <td class="n ${isNum(x.deviation) ? (x.deviation > 0.005 ? 'up' : x.deviation < -0.005 ? 'down' : '') : ''}">${isNum(x.deviation) ? `${x.deviation > 0 ? '+' : ''}${nf(x.deviation)}` : '—'}</td></tr>`).join('')}
  </tbody></table>
  <p class="xs muted">Шкала 0–1: 0 — найнижче значення, 1 — ціль (для часток ІТ і кількості наборів даних — рівень 90% найкращих громад). Відхилення — різниця з медіаною схожих громад.</p>
  ${d.indicators.map(x => `<h3>${esc(x.name)} ${isNum(x.z) ? (d.strong.includes(x.code) ? '<span class="badge good">сильна сторона</span>' : d.weak.includes(x.code) ? '<span class="badge bad">що покращити</span>' : '') : '<span class="badge">немає даних</span>'}</h3>
    <p class="small">${x.value ? `Значення: <b>${esc(x.value)}</b>${x.peer_raw ? ` (медіана схожих громад — ${esc(x.peer_raw)})` : ''}. ` : ''}${esc(x.interpretation || `Даних немає: ${x.missing}.`)} <span class="muted">${esc(x.why || '')}</span></p>`).join('')}
  <div class="run"><span>${footer}</span><span>2</span></div>
</section>

<section class="page">
  <h2>Що зробити: ${d.steps.length} ${d.steps.length >= 5 ? 'кроків' : 'кроки'}</h2>
  <p class="small muted">Кроки впорядковано за розміром відставання: спершу — показники, де громада найбільше поступається схожим громадам і цілі.</p>
  <ol class="steps">${d.steps.map(st => `<li><div class="what">${esc(st.what)}</div><div class="why"><b>Показник:</b> ${esc(st.indicator_name)} (${esc(st.indicator)}). ${esc(st.why)}</div></li>`).join('')}</ol>
  <div class="run"><span>${footer}</span><span>3</span></div>
</section>

<section class="page leaders">
  <h2>У кого вчитися</h2>
  <p class="small muted">Громади зі схожими умовами (тип, розмір, статус території), які мають кращі результати саме за слабкими показниками вашої громади, — з ними варто поговорити про практики.</p>
  ${d.leaders.length ? d.leaders.map(l => `<div class="leader"><div class="head"><span>${esc(l.hromada)} <span class="muted xs">${esc(l.oblast)} обл.</span></span><span>індекс ${nf(l.IDM_OD)} · ${l.rank}-е місце</span></div>
      <div class="why">${esc(l.reason)}</div>
      ${l.better.length ? `<div class="small">Краще за вашу громаду: ${l.better.map(b => `${esc(b.name)} — ${esc(b.value ?? nf(b.z))}`).join('; ')}.</div>` : ''}</div>`).join('') : '<p class="muted small">Схожих громад із даними не знайдено.</p>'}
  ${d.oblast_leaders.length ? `<h3>Лідери області</h3>${d.oblast_leaders.map(l => `<div class="leader"><div class="head"><span>${esc(l.hromada)}</span><span>індекс ${nf(l.IDM_OD)} · ${l.rank}-е місце в країні</span></div>
      ${l.better.length ? `<div class="small">Краще за вашу громаду: ${l.better.map(b => `${esc(b.name)} — ${esc(b.value ?? nf(b.z))}`).join('; ')}.</div>` : ''}</div>`).join('')}` : ''}
  <h2>Дані та метод коротко</h2>
  <p class="small">Скринінговий індекс IDM-OD — середнє п’яти показників із відкритих реєстрів, кожен переведено на шкалу 0–1: відкриті дані громади на data.gov.ua (C1), дані про адміністративні послуги (C6), частка ІТ у закупівлях Prozorro (O3), частка конкурентних закупівель (C4) та офіційний вебсайт громади (T6); індекс рахується, якщо є щонайменше 3 з 5 показників. Видатки бюджету на інформатизацію (O6, OpenBudget) наведено як контекст — до індексу вони не входять. Це частина повної методики IDM_TG (24 показники); решта показників збирається анкетою самооцінки.</p>
  <p class="small"><b>Джерела:</b> Prozorro (публічний API), data.gov.ua, OpenBudget (доходи й видатки на інформатизацію), портал «Децентралізація» (адреси сайтів громад) і перевірка сайтів, Держстат (населення на 01.01.2022), ${esc(h.war_source || 'Перелік територій бойових дій та ТОТ (наказ Мінрозвитку №376)')}, межі громад — OCHA/HDX.</p>
  <h3>Обмеження для цієї громади</h3>
  <ul class="small">${d.limits.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
  <div class="run"><span>${footer}</span><span>4</span></div>
</section>
</body></html>`;
}
