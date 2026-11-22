// Профіль громади: HTML-звіт з балами субіндексів, рівнем зрілості та «вузькими місцями».
import fs from 'node:fs';
import path from 'node:path';
import { normalize } from './model.js';

const ROADMAP = {
  ORG: 'Призначити CDTO з окремими повноваженнями, затвердити програму цифрової трансформації з фінансуванням, '
    + 'організувати навчання персоналу та переглянути інформаційні картки послуг щодо вимог паперових довідок.',
  TECH: 'Розширити доступ до державних реєстрів, перевести внутрішній документообіг на КЕП, запровадити '
    + 'позамайданчикове резервне копіювання з тестуванням відновлення та базовий набір кіберзахисту (MFA, план реагування).',
  COLLAB: 'Оприлюднювати й оновлювати відкриті дані, запровадити е-петиції, громадський бюджет і консультації, '
    + "оформити угоди з волонтерськими та civic tech ініціативами з верифікацією учасників.",
  RES: "Забезпечити ЦНАП автономним живленням і резервним зв'язком, розвивати мобільні та асистовані канали, "
    + 'вести журнал інцидентів і регулярно вимірювати довіру та задоволеність мешканців.',
};

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = v => (Number.isFinite(v) ? v.toFixed(2) : 'н/д');
const bar = v => (Number.isFinite(v)
  ? `<div class="bar"><div style="width:${Math.round(v * 100)}%"></div></div> ${v.toFixed(2)}`
  : '<span class="na">н/д</span>');

export function hromadaProfile(cfg, raw, z, r) {
  const rows = [];
  for (const [sub, meta] of Object.entries(cfg.subindices)) {
    rows.push(`<tr class="sub"><td colspan="3">${esc(meta.name)} (${sub})</td><td>${bar(r[`S_${sub}`])}</td></tr>`);
    for (const ind of cfg.bySubindex(sub)) {
      const v = raw[ind.code];
      const shown = v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v)) ? '' : v;
      rows.push(`<tr><td>${ind.code}</td><td>${esc(ind.name)}</td><td>${esc(shown)}</td><td>${bar(z[ind.code])}</td></tr>`);
    }
  }
  const weak = r.weakest_subindex;
  return `<!doctype html><html lang="uk"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Профіль IDM_TG</title>
<style>
body{font-family:system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#1b1b1b;background:#fff}
table{border-collapse:collapse;width:100%}td{padding:4px 6px;border-bottom:1px solid #e5e5e5;vertical-align:top}
tr.sub td{background:#eef3f8;font-weight:600}.bar{display:inline-block;width:120px;height:10px;background:#e5e5e5;border-radius:5px;vertical-align:middle}
.bar div{height:100%;background:#2f6db3;border-radius:5px}.na{color:#888}.kpi{display:flex;gap:24px;flex-wrap:wrap}
.kpi div{background:#f5f7fa;padding:12px 16px;border-radius:8px}.kpi b{font-size:1.5em;display:block}
</style></head><body>
<h1>${esc(raw.hromada || r.katottg)}</h1><p>Код КАТОТТГ: ${esc(r.katottg)}</p>
<div class="kpi"><div>Індекс спроможності IDM<b>${fmt(r.IDM)}</b></div>
<div>Індекс стійкості IRO<b>${fmt(r.IRO)}</b></div>
<div>Рівень зрілості<b>${esc(r.level_name)}</b></div>
<div>Тип<b style="font-size:1em">${esc(r.typology)}</b></div></div>
<h2>Бали за індикаторами</h2><table>${rows.join('')}</table>
<h2>Пріоритет дорожньої карти</h2><p>Найслабший вимір: <b>${esc(cfg.subindices[weak]?.name ?? '—')}</b>.</p>
<p>${ROADMAP[weak] ?? ''}</p></body></html>`;
}

export function writeProfiles(cfg, rawRows, results, outDir, goalposts) {
  fs.mkdirSync(outDir, { recursive: true });
  const norm = normalize(cfg, rawRows, goalposts);
  const paths = [];
  results.forEach((r, k) => {
    if (!Number.isFinite(r.IDM)) return;
    const p = path.join(outDir, `profile_${r.katottg}.html`);
    fs.writeFileSync(p, hromadaProfile(cfg, rawRows[k], norm[k], r), 'utf8');
    paths.push(p);
  });
  return paths;
}
