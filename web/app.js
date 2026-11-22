// Інтерфейс платформи «ГромадаПульс» (індекс IDM_TG): односторінковий застосунок без зовнішніх бібліотек.
// Маршрути: #/ (огляд), #/hromady (перелік), #/h/<katottg> (профіль),
// #/mapa (мапа), #/porivniannia/<katottg,katottg,…> (порівняння 2–4 громад), #/metodyka (методика і словник).
import { createMap } from './map.js';

const app = document.getElementById('app');
const pop = document.getElementById('pop');
const DEFAULT_FILTERS = { q: '', oblast: '', type: '', size: '', war: '', level: '', complete: false, preset: '', sort: 'IDM_OD', dir: -1, page: 1 };
const state = {
  meta: null,
  list: null,
  filters: { ...DEFAULT_FILTERS },
  cols: new Set(parseJson(load('idm.cols'), [])),
  compare: parseJson(load('idm.compare'), []),
};
Object.assign(state.filters, parseJson(load('idm.filters2'), {}));

function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
function save(k, v) { try { localStorage.setItem(k, v); } catch { /* сховище недоступне */ } }
function parseJson(s, d) { try { return s ? JSON.parse(s) : d; } catch { return d; } }

// ------------------------------------------------------------------ утиліти

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NA = '<span class="na">немає даних</span>';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const nf = (v, d = 2) => v.toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
const f2 = v => (isNum(v) ? nf(v, 2) : NA);
const fInt = v => (isNum(v) ? Math.round(v).toLocaleString('uk-UA') : NA);
const fRaw = v => (isNum(v) ? v.toLocaleString('uk-UA', { maximumFractionDigits: 2 }) : NA);
const fMoney = v => (isNum(v) ? `${(v / 1e6).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} млн грн` : NA);
const fPct = v => `${Math.round(v * 100)}%`;
// перцентиль округлюється вниз, щоб «вище, ніж у 100%» було лише для справді найвищого значення
const fPctile = v => `${Math.floor(v * 100 + 1e-9)}%`;
const median = xs => {
  const v = xs.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = (v.length - 1) / 2;
  return (v[Math.floor(m)] + v[Math.ceil(m)]) / 2;
};
/** Частка значень у групі, строго нижчих за v (0–1). */
const below = (v, xs) => {
  const arr = xs.filter(isNum);
  return isNum(v) && arr.length > 1 ? arr.filter(x => x < v).length / (arr.length - 1 || 1) : null;
};
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
/** Тип громади: з контексту або з назви. */
const hType = r => r.X_TYPE || r.context?.X_TYPE || (/(міська|селищна|сільська)\s*$/.exec(r.hromada || '')?.[1] ?? '');
const TYPE_PLURAL = { 'міська': 'міських', 'селищна': 'селищних', 'сільська': 'сільських' };

async function api(path, opts) {
  let res;
  try { res = await fetch(path, opts); } catch {
    throw new Error('Сервер платформи недоступний. Перевірте, що npm start ще працює в Терміналі.');
  }
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const body = isJson ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status });
  return body;
}

async function getMeta(force) {
  if (!state.meta || force) {
    state.meta = await api('/api/meta');
    const foot = document.getElementById('navmenu-foot'), d = state.meta.data;
    if (foot && d?.updated) foot.textContent = `Дані станом на ${new Date(d.updated).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' })}`;
  }
  return state.meta;
}
async function getList(force) {
  if (!state.list || force) {
    const list = await api('/api/hromadas');
    list.allOD = list.items.map(r => r.IDM_OD).filter(isNum);
    // блоки на основі анкети (рівні, типи A–D, IDM_TG, IRO) показуються лише тоді, коли є хоч одна анкета
    list.hasSurveys = list.items.some(r => r.has_survey);
    state.list = list;
  }
  return state.list;
}

// ------------------------------------------------------------------ словник метрик і підказки

const SRC = {
  OD: { name: 'Відкриті дані', plain: 'рахується автоматично з державних реєстрів' },
  SA: { name: 'Анкета самооцінки', plain: 'заповнює відповідальний за цифровізацію (CDTO) громади' },
  CS: { name: 'Опитування мешканців', plain: 'проводиться окремо серед мешканців громади' },
};

/** Опис метрики за кодом: індикатор з паспорта або термін зі словника. */
function term(code) {
  const m = state.meta;
  const ind = m?.indicators.find(i => i.code === code);
  if (ind) {
    return {
      code, name: ind.short_name || ind.name, full: ind.name, plain: ind.plain || ind.definition,
      how: ind.definition, why: ind.why, unit: ind.unit, source: ind.source, source_detail: ind.source_detail,
      source_url: ind.source_url, direction: ind.direction, ind,
    };
  }
  const g = m?.glossary?.[code];
  if (g) return { code, name: g.short_name || g.name, full: g.name, plain: g.plain, how: g.how, why: g.why };
  if (m?.subindices?.[code]) return { code, name: m.subindices[code].name, full: m.subindices[code].name, plain: `Субіндекс ${code}: середнє нормованих показників цього виміру.` };
  return { code, name: code, full: code, plain: '' };
}
const tName = code => term(code).name;
const info = code => {
  const t = term(code);
  return `<button type="button" class="info" data-term="${esc(code)}" aria-label="Що означає «${esc(t.name)}»" aria-expanded="false">?</button>`;
};
const codeTag = code => `<span class="code" title="Код у методиці">${esc(code)}</span>`;

function popContent(code) {
  const t = term(code);
  const src = t.source ? SRC[t.source] : null;
  return `<h4>${esc(t.full)}${t.code && t.full !== t.code ? ` <span class="muted">(${esc(t.code)})</span>` : ''}</h4>
    ${t.plain ? `<p><span class="k">Що показує</span>${esc(t.plain)}</p>` : ''}
    ${t.how && t.how !== t.plain ? `<p><span class="k">Як рахується</span>${esc(t.how)}</p>` : ''}
    ${t.direction ? `<p><span class="k">Напрям</span>${t.direction === -1 ? 'менше — краще' : 'більше — краще'}</p>` : ''}
    ${t.why ? `<p><span class="k">Чому це важливо</span>${esc(t.why)}</p>` : ''}
    ${src ? `<p><span class="k">Джерело</span>${esc(src.name)}${t.source_detail ? `: ${esc(t.source_detail)}` : ''}${t.source_url ? ` · <a href="${esc(t.source_url)}" target="_blank" rel="noopener">${esc(new URL(t.source_url).host)}</a>` : ''}</p>` : ''}
    ${state.meta && glossaryGroups(state.meta, true).some(g => g.items.some(([c]) => c === code)) ? `<a class="pop-more" href="#/metodyka" data-scroll-after="g-${esc(code)}">Детальніше у словнику →</a>` : ''}`;
}

let popFor = null;
function showPop(btn) {
  if (popFor === btn) return;
  hidePop();
  pop.innerHTML = popContent(btn.dataset.term);
  pop.hidden = false;
  popFor = btn;
  btn.setAttribute('aria-expanded', 'true');
  btn.setAttribute('aria-describedby', 'pop');
  const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  let left = r.left + window.scrollX - 12;
  left = Math.max(8, Math.min(left, window.scrollX + document.documentElement.clientWidth - w - 8));
  let top = r.bottom + window.scrollY + 6;
  if (r.bottom + h + 12 > window.innerHeight && r.top > h + 12) top = r.top + window.scrollY - h - 6;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}
pop.addEventListener('click', e => {
  const a = e.target.closest('a[data-scroll-after]');
  if (!a) return;
  state.scrollAfter = a.dataset.scrollAfter;
  hidePop();
  if (location.hash === a.getAttribute('href')) { e.preventDefault(); route(); }
});
function hidePop() {
  if (!popFor) return;
  popFor.setAttribute('aria-expanded', 'false');
  popFor.removeAttribute('aria-describedby');
  popFor = null;
  pop.hidden = true;
}
document.addEventListener('click', e => {
  const b = e.target.closest('.info');
  if (b) { e.preventDefault(); e.stopPropagation(); if (popFor === b) hidePop(); else showPop(b); return; }
  if (!e.target.closest('#pop')) hidePop();
}, true);
document.addEventListener('focusin', e => { const b = e.target.closest?.('.info'); if (b) showPop(b); });
document.addEventListener('mouseover', e => { const b = e.target.closest?.('.info'); if (b) showPop(b); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const b = popFor; hidePop(); b?.focus(); } });
window.addEventListener('scroll', () => { if (popFor && !popFor.matches(':focus')) hidePop(); }, { passive: true });

// ------------------------------------------------------------------ візуальні елементи

/** Колір послідовної палітри для значення індексу 0–1. */
const seqColor = v => (isNum(v) ? `var(--seq${Math.min(5, 1 + Math.floor(Math.max(0, v) * 5))})` : 'var(--surface-2)');
const levelBadge = (level, name) => {
  if (!isNum(level)) return `<span class="badge" title="Рівень визначається за анкетою самооцінки">${esc(name && name !== 'немає анкети' ? name : 'немає анкети')}</span>`;
  return `<span class="badge lvl${level}">${level} · ${esc(name)}</span>`;
};
const srcBadge = s => `<span class="badge src-${esc(s)}" title="${esc(SRC[s]?.plain || '')}">${esc(SRC[s]?.name || s)}</span>`;
const bar = (v, mark, label = 'Медіана області') => `<div class="bar" aria-hidden="true">${isNum(v) ? `<i style="width:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%;background:${seqColor(v)}"></i>` : ''}${isNum(mark) ? `<b style="left:calc(${Math.round(mark * 100)}% - 1px)" title="${esc(label)}: ${nf(mark)}"></b>` : ''}</div>`;
const barCell = (v, mark) => `<div class="barcell">${bar(v, mark)}<span class="v">${isNum(v) ? nf(v) : '—'}</span></div>`;
/** Значення індексу: число, смуга і перцентиль серед усіх громад. */
function idxCell(v, all) {
  if (!isNum(v)) return NA;
  const p = below(v, all);
  return `<div class="idx" aria-label="${nf(v)}${p !== null ? `, вище ніж у ${fPctile(p)} громад` : ''}"><span class="v">${nf(v)}</span>${bar(v)}
    ${p !== null ? `<span class="p">вище ніж у ${fPctile(p)}</span>` : ''}</div>`;
}
const WAR_LABELS = { 0: 'тил', 1: 'можливі бойові дії', 2: 'активні бойові дії', 3: 'тимчасово окупована' };
const warBadge = v => (isNum(v) ? `<span class="badge war${v}" title="Статус території за Переліком Мінрозвитку">${esc(WAR_LABELS[v] ?? v)}</span>` : '');
/** Чому немає скринінгового індексу: правило покриття або немає даних. */
const odMissing = r => (r.od_insufficient ? `недостатньо даних: є ${Math.round((r.od_coverage ?? 0) * 5)} з 5 показників (потрібно щонайменше 3)` : 'немає відкритих даних');
const ctxBadge = i => (i.index === false || i.index === 0 ? ' <span class="badge" title="Показується для інформації, до скринінгового індексу не входить">контекст, не входить до індексу</span>' : '');
const stabBadge = s => `<span class="badge ${s === 'стабільний' ? 'ok' : s === 'нестабільний' ? 'bad' : 'prov'}">${esc(s)}</span>`;
const LEVEL_COLORS = { 1: 'var(--lvl1)', 2: 'var(--lvl2)', 3: 'var(--lvl3)', 4: 'var(--lvl4)', 0: 'var(--lvl0)' };

/** Значення індикатора з одиницею. */
function fmtInd(code, v) {
  const t = term(code), i = t.ind;
  if (!isNum(v)) return null;
  if (!i) return fRaw(v);
  if (i.type === 'binary') return v ? 'так' : 'ні';
  if (i.type === 'percent') return `${fRaw(v)}%`;
  if (i.type === 'ordinal') return `${fRaw(v)} з ${i.scale_max ?? (Array.isArray(i.goalposts) ? i.goalposts[1] : '')}`;
  if (i.type === 'count') return `${fInt(v)} ${esc(t.unit || '')}`.trim();
  return fRaw(v);
}

/** Чому немає значення індикатора для громади. */
function whyMissing(r, code) {
  const i = term(code).ind;
  if (!i) return 'немає даних';
  if (i.source === 'SA') return r.has_survey ? 'не заповнено в анкеті' : 'потрібна анкета самооцінки';
  if (i.source === 'CS') return r.has_survey ? 'немає результатів опитування' : 'потрібне опитування мешканців';
  if (code === 'C1' || code === 'C6') {
    const m = r.datagov?.match ?? r.datagov_match;
    if (m === 'none') return 'раду не знайдено на data.gov.ua';
    if (m === 'ambiguous') return 'кілька однойменних рад на data.gov.ua — потрібне ручне зіставлення';
    return 'дані data.gov.ua ще не зібрано';
  }
  if (code === 'O6') return r.ids?.budget_code === null ? 'немає коду бюджету' : 'немає даних про видатки в OpenBudget';
  if (code === 'T6') return 'на порталі «Децентралізація» немає посилання на сайт громади';
  if (code === 'O3' || code === 'C4') {
    const p = r.prozorro || { match: r.prozorro_match, coverage: r.prozorro_coverage };
    if (p.match === 'none') return 'раду не знайдено серед замовників Prozorro';
    if (p.match === 'ambiguous') return 'неоднозначне зіставлення замовника в Prozorro';
    if (isNum(p.coverage)) return p.n_index ? 'у завантаженій вибірці ще немає завершених закупівель' : 'немає закупівель за рік';
    return 'дані Prozorro ще не зібрано';
  }
  return 'немає даних';
}
const provisional = (r, code) => {
  const c = r.prozorro_coverage ?? r.prozorro?.coverage;
  return (code === 'O3' || code === 'C4') && isNum(c) && c < 1
    ? ` <span class="badge prov" title="Оцінка за випадковою вибіркою закупівель; завантаження з Prozorro триває">попередньо, вибірка ${Math.max(1, Math.round(c * 100))}%</span>` : '';
};
const valueOrWhy = (r, code, v) => {
  const s = fmtInd(code, v);
  return s !== null ? `${s}${provisional(r, code)}` : `<span class="badge none">немає даних — ${esc(whyMissing(r, code))}</span>`;
};

/** Повнота даних: data.gov.ua, Prozorro, анкета. */
function completeness(r) {
  const has = c => isNum(r.raw?.[c]);
  const dg = has('C1') || has('C6'), pz = has('O3') || has('C4');
  const pzCls = pz ? (isNum(r.prozorro_coverage) && r.prozorro_coverage < 1 ? 'half' : 'on') : '';
  const parts = [
    ['data.gov.ua', dg ? 'on' : '', dg ? 'є' : whyMissing(r, 'C1')],
    ['Prozorro', pzCls, pz ? (pzCls === 'half' ? `попередньо, вибірка ${fPct(r.prozorro_coverage)}` : 'є') : whyMissing(r, 'O3')],
    ['Анкета', r.has_survey ? 'on' : '', r.has_survey ? 'є' : 'ще не заповнена'],
  ];
  const text = parts.map(([n, , s]) => `${n}: ${s}`).join('; ');
  return `<span class="dots" title="${esc(text)}" aria-label="${esc(text)}">${parts.map(([, c]) => `<i class="dot ${c}"></i>`).join('')}
    <span class="xs muted">${isNum(r.od_coverage) ? fPct(r.od_coverage) : '0%'}</span></span>`;
}

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach(a => {
    a.classList.toggle('active', a.dataset.nav === name);
    if (a.dataset.nav === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // меню «Про дані» підсвічується, коли відкрито одну з його сторінок
  document.getElementById('navmenu-btn').classList.toggle('active', ['metodyka', 'slovnyk', 'yakist'].includes(name));
  document.querySelector('.topbar-inner').classList.remove('open');
  document.getElementById('burger').setAttribute('aria-expanded', 'false');
  fillQuick();
  closeNavMenu();
  updateCompareCount();
  const foot = document.getElementById('navmenu-foot');
  const d = state.meta?.data;
  if (foot && d?.updated) foot.textContent = `Дані станом на ${new Date(d.updated).toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' })}`;
}

const navBtn = document.getElementById('navmenu-btn'), navList = document.getElementById('navmenu-list');
function closeNavMenu() { navList.hidden = true; navBtn.setAttribute('aria-expanded', 'false'); }
function openNavMenu(focusFirst) {
  navList.hidden = false; navBtn.setAttribute('aria-expanded', 'true');
  if (focusFirst) navList.querySelector('a')?.focus();
}
navBtn.addEventListener('click', () => (navList.hidden ? openNavMenu(false) : closeNavMenu()));
navBtn.addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); openNavMenu(true); } });
navList.addEventListener('keydown', e => {
  const items = [...navList.querySelectorAll('a')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  if (e.key === 'Escape') { closeNavMenu(); navBtn.focus(); }
});
navList.addEventListener('click', e => {
  const a = e.target.closest('a[data-scroll-after]');
  if (a) {
    state.scrollAfter = a.dataset.scrollAfter;
    // той самий маршрут не викликає hashchange — перемальовуємо сторінку вручну
    if (location.hash === a.getAttribute('href')) { e.preventDefault(); route(); }
  }
  closeNavMenu();
});
document.addEventListener('click', e => { if (!e.target.closest('#navmenu')) closeNavMenu(); });
try { localStorage.removeItem('idm.theme'); localStorage.removeItem('idm.theme.v'); } catch { /* сховище недоступне */ }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !navList.hidden) { closeNavMenu(); navBtn.focus(); } });
document.getElementById('burger').addEventListener('click', e => {
  const open = document.querySelector('.topbar-inner').classList.toggle('open');
  e.currentTarget.setAttribute('aria-expanded', String(open));
});

// швидкий пошук громади в шапці: вибір із підказок відкриває профіль
const quick = document.getElementById('quick');
let quickMap = null;
function fillQuick() {
  if (quickMap || !state.list) return;
  quickMap = new Map(state.list.items.map(r => [`${r.hromada} (${r.oblast})`, r.katottg]));
  document.getElementById('quick-options').innerHTML = [...quickMap.keys()].map(k => `<option value="${esc(k)}"></option>`).join('');
}
function openQuick(k) {
  quick.value = ''; quick.blur();
  if (state.quickReport) { state.quickReport = false; quick.placeholder = 'Знайти громаду…'; window.open(`/report/${encodeURIComponent(k)}`, '_blank', 'noopener'); return; }
  location.hash = `#/h/${encodeURIComponent(k)}`;
}
quick.addEventListener('blur', () => setTimeout(() => { if (!quick.value) { state.quickReport = false; quick.placeholder = 'Знайти громаду…'; } }, 300));
quick.addEventListener('focus', async () => { if (!quickMap) { await getList().catch(() => null); fillQuick(); } });
quick.addEventListener('change', () => {
  const k = quickMap?.get(quick.value);
  if (k) openQuick(k);
});
quick.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !quickMap) return;
  const q = quick.value.trim().toLowerCase();
  const hit = [...quickMap].find(([name]) => name.toLowerCase().startsWith(q)) || [...quickMap].find(([name]) => name.toLowerCase().includes(q));
  if (hit) openQuick(hit[1]);
});
function updateCompareCount() {
  const el = document.getElementById('cmp-count');
  el.hidden = !state.compare.length;
  el.textContent = state.compare.length;
}
function toggleCompare(id, on) {
  const set = state.compare.filter(x => x !== id);
  if (on) { if (set.length >= 4) return false; set.push(id); }
  state.compare = set;
  save('idm.compare', JSON.stringify(set));
  updateCompareCount();
  return true;
}

// ------------------------------------------------------------------ показники для мапи

const MAP_METRICS = [
  { id: 'IDM_OD', title: 'Скринінговий індекс', term: 'IDM_OD', value: r => r.IDM_OD, format: v => nf(v) },
  { id: 'od_coverage', title: 'Повнота даних', term: 'od_coverage', value: r => (isNum(r.od_coverage) ? r.od_coverage : 0),
    format: v => fPct(v), categories: [{ label: '0%', test: v => v === 0 }, { label: '1–99%', test: v => v > 0 && v < 1 }, { label: '100%', test: v => v >= 1 }] },
  { id: 'C1', title: 'Відкриті дані', term: 'C1', value: r => r.raw?.C1, format: v => `${Math.round(v)}` },
  { id: 'C6', title: 'Відкриті дані про послуги', term: 'C6', value: r => r.raw?.C6, format: v => (v ? 'так' : 'ні'),
    categories: [{ label: 'ні', test: v => !v }, { label: 'так', test: v => !!v }] },
  { id: 'O3', title: 'Частка ІТ у закупівлях', term: 'O3', value: r => r.raw?.O3, format: v => `${v.toLocaleString('uk-UA', { maximumFractionDigits: 1 })}%` },
  { id: 'C4', title: 'Конкурентні закупівлі', term: 'C4', value: r => r.raw?.C4, format: v => `${Math.round(v)}%` },
  { id: 'O6', title: 'Видатки на інформатизацію (контекст)', term: 'O6', value: r => r.raw?.O6, format: v => `${v.toLocaleString('uk-UA', { maximumFractionDigits: 2 })}%` },
  { id: 'T6', title: 'Вебсайт громади', term: 'T6', value: r => r.raw?.T6, format: v => `${Math.round(v)} з 9` },
  { id: 'X_POP', title: 'Населення (оцінка 2022)', term: 'X_POP', value: r => r.X_POP, format: v => fInt(v) },
  { id: 'X_REV_PC', title: 'Доходи на мешканця (наближено)', term: 'X_REV_PC', value: r => r.X_REV_PC, format: v => `${fInt(v)} грн` },
  { id: 'X_WAR', title: 'Статус території', term: 'X_WAR', value: r => r.X_WAR, format: v => WAR_LABELS[v] ?? v,
    categories: [0, 1, 2, 3].map(k => ({ label: WAR_LABELS[k], test: v => v === k, color: `var(--war${k})` })) },
  { id: 'prozorro_coverage', title: 'Вибірка Prozorro', term: 'prozorro_coverage', value: r => r.prozorro_coverage, format: v => fPct(v) },
];
const mapMetric = id => { const m = MAP_METRICS.find(x => x.id === id) || MAP_METRICS[0]; return { ...m, metricName: m.title }; };
const goProfile = k => { location.hash = `#/h/${encodeURIComponent(k)}`; };

// ------------------------------------------------------------------ огляд

function emptyState(meta) {
  const inf = meta.data;
  return `<div class="card empty"><h2>Реальних даних ще немає</h2>
    <p class="muted">Платформа читає файли з папки <code>${esc(inf.dir)}</code>:</p>
    <p class="muted"><code>crosswalk*.csv</code>: перелік громад (команда <code>crosswalk</code>);
    <code>open_data*.csv</code>: відкриті дані (команда <code>fetch</code>);
    <code>surveys/*.xlsx</code>: заповнені анкети.</p></div>`;
}

/** Анімації «Огляду»: лічильники KPI (з урахуванням prefers-reduced-motion). */
function animateOverview() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  app.querySelectorAll('[data-count]').forEach(el => {
    const to = Number(el.dataset.count), dec = Number(el.dataset.dec || 0), t0 = performance.now(), dur = 900;
    const tick = now => {
      const p = Math.min(1, (now - t0) / dur), e = 1 - (1 - p) ** 3, v = to * e;
      el.textContent = dec ? nf(v, dec) : fInt(v);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function levelChart(items) {
  const groups = [1, 2, 3, 4].map(l => ({ l, n: items.filter(r => r.level === l).length }));
  const noSurvey = items.filter(r => !isNum(r.level)).length;
  const names = Object.fromEntries((state.meta.levels || []).map(x => [x.level, x.name]));
  const max = Math.max(1, ...groups.map(g => g.n));
  const rows = groups.map(g => `
    <div class="sub-row"><div>${levelBadge(g.l, names[g.l])}</div>
      <div class="bar" role="img" aria-label="${g.n} громад"><i style="width:${(g.n / max) * 100}%;background:${LEVEL_COLORS[g.l]}"></i></div>
      <div class="val">${g.n}</div></div>`).join('');
  const surveyed = items.length - noSurvey;
  return `${rows}<p class="small muted mt">${surveyed
    ? `Рівень визначено для ${surveyed} ${plural(surveyed, 'громади', 'громад', 'громад')}, які заповнили анкету самооцінки. Ще ${noSurvey} — без анкети.`
    : `Рівень зрілості визначається лише за анкетою самооцінки, а її ще не заповнила жодна громада. Поки що порівнюйте громади за скринінговим індексом.`}</p>`;
}

function histogram(values, wide = false) {
  const v = values.filter(isNum);
  if (!v.length) return `<p class="muted">Ще немає громад зі скринінговим індексом.</p>`;
  const bins = 10, counts = new Array(bins).fill(0);
  v.forEach(x => { counts[Math.min(bins - 1, Math.floor(x * bins))]++; });
  // верхнє поле під підпис медіани, щоб він не накладався на підписи стовпчиків
  // ширина у координатах SVG відповідає ширині картки, щоб шрифт лишався дрібним
  const narrow = window.innerWidth < 720;
  const W = narrow ? 380 : wide ? 1000 : 520, H = narrow ? 240 : wide ? 230 : 210, pad = 24, top = 46, bw = (W - pad * 2) / bins, max = Math.max(...counts);
  const md = median(v);
  const mx = pad + md * (W - pad * 2);
  const plotH = H - pad - top;
  const rects = counts.map((c, k) => {
    const h = max ? (plotH * c) / max : 0, cx = pad + k * bw + bw / 2;
    // підпис над стовпчиком, а якщо він перетинає лінію медіани — трохи вбік від неї
    const nearLine = Math.abs(cx - mx) < 22;
    const tx = nearLine ? (cx < mx ? mx - 6 : mx + 6) : cx;
    return `<rect x="${pad + k * bw + 2}" y="${H - pad - h}" width="${bw - 4}" height="${h}" rx="3" fill="${seqColor((k + 0.5) / bins)}"><title>${nf(k / bins, 1)}–${nf((k + 1) / bins, 1)}: ${c} громад</title></rect>
      ${c ? `<text x="${tx}" y="${H - pad - h - 5}" text-anchor="${nearLine ? (cx < mx ? 'end' : 'start') : 'middle'}">${c}</text>` : ''}`;
  }).join('');
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map(t => `<line x1="${pad + t * (W - pad * 2)}" x2="${pad + t * (W - pad * 2)}" y1="${H - pad}" y2="${H - pad + 4}" stroke="var(--border)"/>
    <text x="${pad + t * (W - pad * 2)}" y="${H - 8}" text-anchor="middle">${nf(t, 1)}</text>`).join('');
  const lblW = 84, flip = mx + lblW / 2 > W - 4 ? -1 : mx - lblW / 2 < 4 ? 1 : 0;
  const lx = flip === -1 ? W - 4 - lblW : flip === 1 ? 4 : mx - lblW / 2;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Розподіл скринінгового індексу: медіана ${nf(md)}">
    <line x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}" stroke="var(--border)"/>${rects}${ticks}
    <line x1="${mx}" x2="${mx}" y1="${26}" y2="${H - pad}" stroke="var(--text)" stroke-dasharray="3 3" opacity=".6"/>
    <rect x="${lx}" y="6" width="${lblW}" height="18" rx="9" fill="var(--surface-2)" stroke="var(--border)"/>
    <text x="${lx + lblW / 2}" y="19" text-anchor="middle">медіана ${nf(md)}</text></svg>
    <p class="small muted">Кожен стовпчик — кількість громад з індексом у проміжку шириною 0,1. Що правіше, то вищий індекс.</p>`;
}

/** Горизонтальна діаграма: області за медіаною скринінгового індексу. */
function oblastChart(items) {
  const groups = new Map();
  for (const r of items) if (r.oblast) { if (!groups.has(r.oblast)) groups.set(r.oblast, []); groups.get(r.oblast).push(r); }
  const rows = [...groups].map(([o, rs]) => ({ o, n: rs.length, nOD: rs.filter(r => isNum(r.IDM_OD)).length, m: median(rs.map(r => r.IDM_OD)) }))
    .filter(x => isNum(x.m)).sort((a, b) => b.m - a.m);
  if (!rows.length) return '<p class="muted">Немає даних.</p>';
  const narrow = window.innerWidth < 720;
  const max = Math.max(...rows.map(x => x.m)), rowH = 22, labW = narrow ? 120 : 200, W = narrow ? 420 : 1100, valW = narrow ? 40 : 60, H = rows.length * rowH + 8;
  const national = median(items.map(r => r.IDM_OD));
  const sx = v => labW + (v / max) * (W - labW - valW);
  const bars = rows.map((x, k) => `
    <a href="#/hromady" data-oblast="${esc(x.o)}" aria-label="${esc(x.o)}: медіана ${nf(x.m)}, ${x.nOD} громад з індексом">
      <text class="lbl" x="${labW - 8}" y="${k * rowH + 17}" text-anchor="end">${esc(x.o)}</text>
      <rect class="b" x="${labW}" y="${k * rowH + 5}" width="${Math.max(1, sx(x.m) - labW)}" height="${rowH - 9}" rx="3" fill="var(--seq4)"><title>${esc(x.o)}: медіана ${nf(x.m)} · громад з індексом ${x.nOD} з ${x.n}</title></rect>
      <text x="${sx(x.m) + 6}" y="${k * rowH + 17}">${nf(x.m)}</text></a>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H + 18}" width="100%" role="img" aria-label="Області за медіаною скринінгового індексу">
    ${bars}
    <line x1="${sx(national)}" x2="${sx(national)}" y1="0" y2="${H}" stroke="var(--text)" stroke-dasharray="3 3" opacity=".55"/>
    <text x="${sx(national)}" y="${H + 14}" text-anchor="middle">медіана країни ${nf(national)}</text></svg>
    <p class="small muted">Натисніть на область, щоб побачити її громади.</p>`;
}

async function renderOverview() {
  setNav('overview');
  const [meta, list] = await Promise.all([getMeta(), getList()]);
  const items = list.items;
  if (!items.length) { app.innerHTML = `<h1>Огляд</h1>${emptyState(meta)}`; return; }
  const withOD = items.filter(r => isNum(r.IDM_OD));
  const withSurvey = items.filter(r => r.has_survey).length;
  const full = items.filter(r => r.od_coverage === 1).length;
  const inf = meta.data;
  const oblasts = new Set(items.map(r => r.oblast).filter(Boolean)).size;
  const md = median(items.map(r => r.IDM_OD));
  const top = withOD.slice().sort((a, b) => b.IDM_OD - a.IDM_OD).slice(0, 10);

  app.innerHTML = `
    <div class="section-title" style="margin-top:0"><h1>Цифрова зрілість громад України</h1>
      <span class="muted small">${inf.updated ? `дані станом на ${new Date(inf.updated).toLocaleString('uk-UA', { dateStyle: 'long', timeStyle: 'short' })}` : ''}</span></div>
    ${inf.errors?.length ? `<div class="notice warn small">Не вдалося прочитати деякі файли: ${inf.errors.map(esc).join('; ')}</div><br>` : ''}
    <div class="steps3">
      <div class="step3 card" style="--d:0">
        <div class="step3-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6M5 11.5v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6"/></svg></div>
        <div><div class="step3-k">1 · Дані</div>
          <p>Автоматично з відкритих реєстрів для всіх <b>${fInt(items.length)}</b> громад</p>
          <div class="src-chips"><span>Prozorro</span><span>data.gov.ua</span><span>OpenBudget</span><span>сайти громад</span><span>Держстат</span></div></div>
      </div>
      <div class="step3 card" style="--d:1">
        <div class="step3-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 18h16"/><path d="M6 15l4-4 3 3 5-6"/><circle cx="18" cy="8" r="1.6"/></svg></div>
        <div style="flex:1;min-width:0"><div class="step3-k">2 · Скринінговий індекс 0–1 ${info('IDM_OD')}</div>
          <div class="gauge" role="img" aria-label="Шкала індексу від 0 до 1, медіана ${isNum(md) ? nf(md) : '—'}">
            <div class="gauge-bar"></div>
            ${isNum(md) ? `<div class="gauge-mark" style="--x:${(md * 100).toFixed(1)}%"><span>медіана ${nf(md)}</span></div>` : ''}
            <div class="gauge-ax"><span>0</span><span>більше — краще</span><span>1</span></div>
          </div></div>
      </div>
      <div class="step3 card step3-act" style="--d:2">
        <div class="step3-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h12M13 6l6 6-6 6"/></svg></div>
        <div><div class="step3-k">3 · Дійте</div>
          <div class="act-rows">
            <button type="button" class="act-row" data-focus-quick><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg><span class="t">Знайти громаду <small>за назвою</small></span><span class="ch" aria-hidden="true">→</span></button>
            <a class="act-row" href="#/porivniannia"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="7" height="14" rx="1.5"/><rect x="14" y="5" width="7" height="14" rx="1.5"/></svg><span class="t">Порівняти громади <small>до 4 поруч</small></span><span class="ch" aria-hidden="true">→</span></a>
            <button type="button" class="act-row" data-focus-quick="report"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M10 12h5M10 16h5"/></svg><span class="t">Звіт для громади <small>PDF</small></span><span class="ch" aria-hidden="true">→</span></button>
          </div></div>
      </div>
    </div>
    <details class="more small"><summary>Детальніше про індекси</summary>
      <p>Скринінговий індекс <b>IDM-OD</b> рахується без участі громади — лише з п’яти показників відкритих реєстрів (якщо доступна щонайменше половина з них). Повний індекс <b>IDM_TG</b> ${info('IDM')}, стійкість і <b>рівень зрілості</b> ${info('level')} з’являються після анкети самооцінки громади${list.hasSurveys ? '' : ' — поки що жодна громада її не заповнила, тому ці блоки приховано'}. Докладно — у розділі <a href="#/metodyka">«Методика»</a>.</p>
    </details>
    <div class="grid kpis mt">
      <div class="card kpi"><div class="label">Громад у переліку</div><div class="value" data-count="${items.length}">${fInt(items.length)}</div><div class="sub">з ${oblasts} ${plural(oblasts, 'області', 'областей', 'областей')}</div></div>
      <div class="card kpi"><div class="label">Мають скринінговий індекс ${info('IDM_OD')}</div><div class="value" data-count="${withOD.length}">${fInt(withOD.length)}</div><div class="sub">з них з повними відкритими даними: ${fInt(full)}</div></div>
      <div class="card kpi"><div class="label">Медіанний скринінговий індекс</div><div class="value" ${isNum(md) ? `data-count="${md}" data-dec="2"` : ""}>${isNum(md) ? nf(md) : NA}</div><div class="sub">у половини громад індекс нижчий за це значення</div></div>
      ${list.hasSurveys ? `<div class="card kpi"><div class="label">Заповнили анкету ${info('IDM')}</div><div class="value">${fInt(withSurvey)}</div><div class="sub">повний індекс і рівень зрілості</div></div>`
        : `<div class="card kpi"><div class="label">Областей з даними</div><div class="value">${new Set(withOD.map(r => r.oblast)).size}</div><div class="sub">мають громади зі скринінговим індексом</div></div>`}
    </div>
    <div class="card mt"><div class="section-title" style="margin:0 0 8px"><h2>Мапа скринінгового індексу ${info('IDM_OD')}</h2>
      <a href="#/mapa" class="small">Відкрити велику мапу з іншими показниками →</a></div>
      <div id="ov-map" class="map-small"><p class="muted small">Завантаження мапи…</p></div></div>
    <div class="grid ${list.hasSurveys ? 'two' : ''} mt">
      <div class="card"><h2>Розподіл скринінгового індексу ${info('IDM_OD')}</h2>${histogram(items.map(r => r.IDM_OD), !list.hasSurveys)}</div>
      ${list.hasSurveys ? `<div class="card"><h2>Рівні цифрової зрілості ${info('level')}</h2>${levelChart(items)}</div>` : ''}
    </div>
    <div class="card mt"><h2>Області за медіаною скринінгового індексу</h2>${oblastChart(items)}</div>
    <div class="grid mt">
      <div class="card"><h2>Топ-10 громад за скринінговим індексом</h2>
        <div class="table-wrap"><table><thead><tr><th class="num">#</th><th>Громада</th><th class="hide-sm">Область</th><th style="width:40%">Скринінговий індекс</th></tr></thead><tbody>
        ${top.map((r, k) => `<tr class="clickable" data-id="${esc(r.katottg)}"><td class="num">${k + 1}</td>
          <td class="name-cell"><a href="#/h/${encodeURIComponent(r.katottg)}">${esc(r.hromada)}</a></td><td class="hide-sm small">${esc(r.oblast)}</td>
          <td>${barCell(r.IDM_OD)}</td></tr>`).join('')}</tbody></table></div>
        <p class="small mt"><a href="#/hromady" id="all-top">Усі громади за індексом →</a></p></div>
    </div>`;
  app.querySelectorAll('[data-oblast]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault();
    state.filters = { ...DEFAULT_FILTERS, oblast: a.dataset.oblast };
    location.hash = '#/hromady';
  }));
  animateOverview();
  app.querySelectorAll('[data-focus-quick]').forEach(b => b.addEventListener('click', () => {
    state.quickReport = b.dataset.focusQuick === 'report';
    quick.placeholder = state.quickReport ? 'Оберіть громаду для звіту…' : 'Знайти громаду…';
    document.querySelector('.topbar-inner').classList.add('open');
    quick.focus();
  }));
  createMap(document.getElementById('ov-map'), { ...mapMetric('IDM_OD'), items, interactive: false, onClick: goProfile, label: 'Мапа скринінгового індексу громад' })
    .catch(e => { document.getElementById('ov-map').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; });
  document.getElementById('all-top').addEventListener('click', () => { state.filters = { ...DEFAULT_FILTERS }; });
  app.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', e => {
    if (!e.target.closest('a')) location.hash = `#/h/${encodeURIComponent(tr.dataset.id)}`;
  }));
}

// ------------------------------------------------------------------ перелік громад

const COLUMNS = [
  { key: 'hromada', label: 'Назва', type: 'text', always: true },
  { key: 'oblast', label: 'Область', type: 'text', always: true, cls: 'hide-sm' },
  { key: 'X_TYPE', label: 'Тип', type: 'text', always: true, term: 'X_TYPE', cls: 'hide-md' },
  { key: 'IDM_OD', label: 'Скринінговий індекс', type: 'num', always: true, term: 'IDM_OD' },
  { key: 'level', label: 'Рівень', type: 'num', always: true, term: 'level', survey: true },
  { key: 'od_coverage', label: 'Повнота даних', type: 'num', always: true, term: 'od_coverage', cls: 'hide-sm' },
  { key: 'rank_OD', label: 'Місце в країні', type: 'num', asc: true },
  { key: 'rank_OD_oblast', label: 'Місце в області', type: 'num', asc: true },
  { key: 'rank_p05', label: 'Діапазон місць (90%)', type: 'num', asc: true, term: 'stability' },
  { key: 'stability', label: 'Стабільність місця', type: 'text', term: 'stability' },
  { key: 'IDM', label: 'Індекс спроможності', type: 'num', term: 'IDM', survey: true },
  { key: 'IRO', label: 'Стійкість і результати', type: 'num', term: 'IRO', survey: true },
  { key: 'typology', label: 'Тип A–D', type: 'text', term: 'typology', survey: true },
  { key: 'X_POP', label: 'Населення (2022)', type: 'num', term: 'X_POP' },
  { key: 'X_SIZE', label: 'Розмір', type: 'text', term: 'X_SIZE' },
  { key: 'X_REV_PC', label: 'Доходи на мешканця, грн', type: 'num', term: 'X_REV_PC' },
  { key: 'X_WAR', label: 'Статус території', type: 'num', term: 'X_WAR' },
  { key: 'raw.C1', label: 'Відкриті дані', type: 'num', term: 'C1' },
  { key: 'raw.C6', label: 'Дані про послуги', type: 'num', term: 'C6' },
  { key: 'raw.O3', label: 'Частка ІТ у закупівлях', type: 'num', term: 'O3' },
  { key: 'raw.C4', label: 'Конкурентні закупівлі', type: 'num', term: 'C4' },
  { key: 'raw.O6', label: 'Видатки на інформатизацію (контекст)', type: 'num', term: 'O6' },
  { key: 'raw.T6', label: 'Вебсайт громади', type: 'num', term: 'T6' },
  { key: 'IDM_OD4', label: 'Індекс (4 показники, попередня версія)', type: 'num', term: 'IDM_OD' },
  { key: 'prozorro_coverage', label: 'Вибірка Prozorro', type: 'num', term: 'prozorro_coverage' },
];
const get = (r, key) => key.split('.').reduce((o, k) => o?.[k], r);
const PRESETS = [
  { id: 'top', label: 'Найвищий індекс', test: r => isNum(r.IDM_OD), sort: ['IDM_OD', -1] },
  { id: 'nodatagov', label: 'Немає даних на data.gov.ua', test: r => !isNum(r.raw?.C1) && !isNum(r.raw?.C6) },
  { id: 'noprozorro', label: 'Немає даних Prozorro', test: r => !isNum(r.raw?.O3) && !isNum(r.raw?.C4) },
  { id: 'provisional', label: 'Попередні дані Prozorro', test: r => isNum(r.prozorro_coverage) && r.prozorro_coverage < 1 && isNum(r.raw?.O3) },
  { id: 'survey', label: 'Заповнили анкету', test: r => r.has_survey, survey: true },
];
const PAGE = 50;

/** Відбір за всіма фільтрами, крім skip (для підрахунку кількостей у списках). */
function matches(r, f, skip) {
  const q = f.q.trim().toLowerCase();
  if (q && !`${r.hromada} ${r.katottg} ${r.raion} ${r.oblast}`.toLowerCase().includes(q)) return false;
  if (skip !== 'oblast' && f.oblast && r.oblast !== f.oblast) return false;
  if (skip !== 'type' && f.type && hType(r) !== f.type) return false;
  if (skip !== 'size' && f.size && r.X_SIZE !== f.size) return false;
  if (skip !== 'war' && f.war && String(r.X_WAR) !== f.war) return false;
  if (skip !== 'level' && f.level && (f.level === 'none' ? isNum(r.level) : String(r.level) !== f.level)) return false;
  if (skip !== 'complete' && f.complete && r.od_coverage !== 1) return false;
  if (skip !== 'preset' && f.preset) { const p = PRESETS.find(x => x.id === f.preset); if (p && !p.test(r)) return false; }
  return true;
}

function sortRows(rows, f) {
  const col = COLUMNS.find(c => c.key === f.sort) || COLUMNS[3];
  return rows.slice().sort((a, b) => {
    const x = col.key === 'X_TYPE' ? hType(a) : get(a, col.key), y = col.key === 'X_TYPE' ? hType(b) : get(b, col.key);
    if (col.type === 'num') {
      if (!isNum(x) && !isNum(y)) return a.hromada.localeCompare(b.hromada, 'uk');
      if (!isNum(x)) return 1; // порожні значення завжди внизу
      if (!isNum(y)) return -1;
      return (x - y) * f.dir || a.hromada.localeCompare(b.hromada, 'uk');
    }
    return String(x ?? '').localeCompare(String(y ?? ''), 'uk') * f.dir;
  });
}

function cell(r, c, all) {
  switch (c.key) {
    case 'hromada': return `<td class="name-cell"><a href="#/h/${encodeURIComponent(r.katottg)}">${esc(r.hromada || r.katottg)}</a>
      <div class="def">${esc(r.raion ? `${r.raion} район` : '')}</div></td>`;
    case 'oblast': return `<td class="small hide-sm">${esc(r.oblast) || '—'}</td>`;
    case 'X_TYPE': return `<td class="small hide-md">${esc(hType(r)) || '—'}</td>`;
    case 'IDM_OD': return `<td>${idxCell(r.IDM_OD, all)}</td>`;
    case 'level': return `<td>${levelBadge(r.level, r.level_name)}</td>`;
    case 'od_coverage': return `<td class="hide-sm">${completeness(r)}</td>`;
    case 'rank_OD': case 'rank_OD_oblast': return `<td class="num">${isNum(r[c.key]) ? r[c.key] : '—'}</td>`;
    case 'rank_p05': return `<td class="num">${isNum(r.rank_p05) ? `${r.rank_p05}–${r.rank_p95}` : '—'}</td>`;
    case 'stability': return `<td class="small">${r.stability ? stabBadge(r.stability) : '—'}</td>`;
    case 'X_POP': case 'X_REV_PC': return `<td class="num">${isNum(r[c.key]) ? fInt(r[c.key]) : '—'}</td>`;
    case 'X_WAR': return `<td>${warBadge(r.X_WAR) || '—'}</td>`;
    case 'X_SIZE': return `<td class="small">${esc(r.X_SIZE || '—')}</td>`;
    case 'IDM_OD4': return `<td class="num">${isNum(r.IDM_OD4) ? nf(r.IDM_OD4) : '—'}</td>`;
    case 'IDM': case 'IRO': return `<td class="num">${isNum(r[c.key]) ? nf(r[c.key]) : '—'}</td>`;
    case 'typology': return `<td class="small">${r.has_survey ? esc(r.typology) : '—'}</td>`;
    case 'prozorro_coverage': return `<td class="num">${isNum(r.prozorro_coverage) ? fPct(r.prozorro_coverage) : '—'}</td>`;
    default: {
      const code = c.key.split('.')[1];
      const s = fmtInd(code, get(r, c.key));
      return `<td class="num"${s === null ? ` title="${esc(whyMissing(r, code))}"` : ''}>${s ?? '<span class="muted">—</span>'}</td>`;
    }
  }
}

/** Заголовок стовпця для експорту: зрозуміла назва, код і одиниця. */
const exportLabel = c => {
  const code = c.key.startsWith('raw.') ? c.key.slice(4) : c.term && /^[A-Z]\d$/.test(c.term) ? c.term : '';
  const unit = code ? term(code).unit : '';
  return `${c.label}${code ? ` (${code})` : ''}${unit === '%' ? ', %' : ''}${c.key === 'od_coverage' || c.key === 'prozorro_coverage' ? ', частка 0–1' : ''}`;
};
/** Значення для експорту: числа без форматування, порожньо, якщо даних немає. */
function exportValue(r, c) {
  if (c.key === 'rank_p05') return isNum(r.rank_p05) ? `${r.rank_p05}–${r.rank_p95}` : '';
  if (c.key === 'X_WAR') return isNum(r.X_WAR) ? WAR_LABELS[r.X_WAR] : '';
  const v = c.key === 'X_TYPE' ? hType(r) : c.key === 'level' ? (isNum(r.level) ? `${r.level} · ${r.level_name}` : '') : c.key === 'typology' ? (r.has_survey ? r.typology : '') : get(r, c.key);
  return v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? '' : v;
}
function exportNotes(meta, list, cols) {
  const src = meta.data;
  return [
    ['Платформа', 'ГромадаПульс — цифрова зрілість і стійкість громад України (індекс IDM_TG)'],
    ['Дані станом на', src.updated ? new Date(src.updated).toLocaleString('uk-UA') : ''],
    ['Експортовано', new Date().toLocaleString('uk-UA')],
    ...cols.filter(c => c.term).map(c => [exportLabel(c), term(c.term).plain || '']),
    ...(list.items.some(r => isNum(r.prozorro_coverage) && r.prozorro_coverage < 1) ? [['Увага', 'Частка ІТ (O3) і конкурентні закупівлі (C4) — попередні оцінки за випадковою вибіркою закупівель Prozorro; див. стовпець «Вибірка Prozorro».']] : []),
  ];
}
const csvCell = v => { const t = String(v ?? ''); return /[",\n\r;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const csvText = (header, rows) => '\ufeff' + [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function renderList() {
  setNav('hromady');
  const [meta, list] = await Promise.all([getMeta(), getList()]);
  const items = list.items;
  if (!items.length) { app.innerHTML = `<h1>Громади</h1>${emptyState(meta)}`; return; }
  const f = state.filters;
  const oblasts = [...new Set(items.map(r => r.oblast).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk'));
  const types = ['міська', 'селищна', 'сільська'].filter(t => items.some(r => hType(r) === t));
  const S = list.hasSurveys;
  const SIZE_ORDER = ['до 5 тис.', '5–10 тис.', '10–20 тис.', '20–50 тис.', '50–100 тис.', 'понад 100 тис.'];
  const sizes = SIZE_ORDER.filter(z => items.some(r => r.X_SIZE === z));
  const hasWar = items.some(r => isNum(r.X_WAR));
  if (!hasWar) f.war = '';
  // добірки без жодної громади (наприклад, «Попередні дані Prozorro» після повного завантаження) не показуються
  const presets = PRESETS.filter(p => (S || !p.survey) && items.some(p.test));
  if (!S) { if (f.level) f.level = ''; if (f.preset === 'survey') f.preset = ''; if (COLUMNS.find(c => c.key === f.sort)?.survey) [f.sort, f.dir] = ['IDM_OD', -1]; }

  app.innerHTML = `
    <div class="section-title" style="margin-top:0"><h1>Громади</h1><span class="muted small" id="count" aria-live="polite"></span></div>
    <p class="small muted" style="max-width:860px">Перелік усіх громад зі скринінговим індексом ${info('IDM_OD')}. Натисніть на назву, щоб відкрити профіль, або позначте 2–4 громади для порівняння.</p>
    <div class="card">
      <div class="filters" role="search">
        <label class="field grow"><span>Пошук</span><input type="search" id="q" placeholder="Назва громади, район або код КАТОТТГ" value="${esc(f.q)}"></label>
        <label class="field"><span>Область</span><select id="oblast"></select></label>
        <label class="field"><span>Тип громади</span><select id="type"></select></label>
        ${sizes.length ? '<label class="field"><span>Розмір (населення 2022)</span><select id="size"></select></label>' : ''}
        ${hasWar ? '<label class="field"><span>Статус території</span><select id="war"></select></label>' : ''}
        ${S ? '<label class="field"><span>Рівень зрілості</span><select id="level"></select></label>' : ''}
        <label class="check" style="margin-bottom:8px"><input type="checkbox" id="complete" ${f.complete ? 'checked' : ''}> <span id="complete-label">Лише з повними даними</span></label>
        <button type="button" class="btn link" id="reset" style="margin-bottom:2px">Скинути фільтри</button>
      </div>
      <div class="chips" role="group" aria-label="Швидкі добірки"><span class="xs muted">Швидкі добірки:</span>
        ${presets.map(p => `<button type="button" class="chip" data-preset="${p.id}" aria-pressed="${f.preset === p.id}">${esc(p.label)} <span class="xs" data-pcount="${p.id}"></span></button>`).join('')}
      </div>
    </div>
    <div class="toolbar mt">
      <div class="actions"><button type="button" class="btn primary" id="go-compare" hidden></button><span class="small muted" id="cmp-hint"></span></div>
      <div class="actions"><button type="button" class="btn" id="exp-csv" title="Усі громади за поточними фільтрами, видимі стовпці">Завантажити CSV</button>
        <button type="button" class="btn" id="exp-xlsx" title="Усі громади за поточними фільтрами, видимі стовпці; з аркушами «Довідка» і «Кодова книга»">Завантажити XLSX</button>
        <a class="btn link small" href="/api/codebook?format=csv" download>кодова книга</a>
      <div class="colmenu"><button type="button" class="btn" id="cols-btn" aria-expanded="false" aria-controls="cols-menu">Показати стовпці ▾</button>
        <div class="menu" id="cols-menu" hidden>
          ${COLUMNS.filter(c => !c.always && (S || !c.survey)).map(c => `<label><input type="checkbox" data-col="${esc(c.key)}" ${state.cols.has(c.key) ? 'checked' : ''}> ${esc(c.label)}</label>`).join('')}
        </div></div></div>
    </div>
    <div class="table-wrap tall"><table aria-describedby="count">
      <thead><tr id="head"></tr></thead><tbody id="rows"></tbody></table></div>
    <nav class="pager" id="pager" aria-label="Сторінки"></nav>`;

  const fillSelects = () => {
    const cnt = (skip, test) => items.filter(r => matches(r, f, skip) && test(r)).length;
    const opt = (v, label, n, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)} (${n})</option>`;
    document.getElementById('oblast').innerHTML = opt('', 'Усі області', cnt('oblast', () => true), f.oblast)
      + oblasts.map(o => opt(o, o, cnt('oblast', r => r.oblast === o), f.oblast)).join('');
    document.getElementById('type').innerHTML = opt('', 'Усі типи', cnt('type', () => true), f.type)
      + types.map(t => opt(t, t, cnt('type', r => hType(r) === t), f.type)).join('');
    if (hasWar) document.getElementById('war').innerHTML = opt('', 'Будь-який', cnt('war', () => true), f.war)
      + Object.entries(WAR_LABELS).map(([k, l]) => opt(k, l, cnt('war', r => String(r.X_WAR) === k), f.war)).join('');
    if (sizes.length) document.getElementById('size').innerHTML = opt('', 'Усі розміри', cnt('size', () => true), f.size)
      + sizes.map(z => opt(z, z, cnt('size', r => r.X_SIZE === z), f.size)).join('');
    if (S) document.getElementById('level').innerHTML = opt('', 'Усі', cnt('level', () => true), f.level)
      + (meta.levels || []).map(l => opt(String(l.level), `${l.level} · ${l.name}`, cnt('level', r => r.level === l.level), f.level)).join('')
      + opt('none', 'Без рівня (немає анкети)', cnt('level', r => !isNum(r.level)), f.level);
    document.getElementById('complete-label').textContent = `Лише з повними даними (${cnt('complete', r => r.od_coverage === 1)})`;
    for (const p of presets) document.querySelector(`[data-pcount="${p.id}"]`).textContent = `· ${items.filter(r => matches(r, f, 'preset') && p.test(r)).length}`;
    app.querySelectorAll('[data-preset]').forEach(b => b.setAttribute('aria-pressed', String(f.preset === b.dataset.preset)));
  };

  const visibleCols = () => COLUMNS.filter(c => (c.always || state.cols.has(c.key)) && (S || !c.survey));
  const drawHead = () => {
    document.getElementById('head').innerHTML = `<th class="sel"><span class="sr-only">Порівняти</span></th>` + visibleCols().map(c => {
      const on = c.key === f.sort;
      const aria = on ? (f.dir < 0 ? 'descending' : 'ascending') : 'none';
      return `<th class="${c.type === 'num' && !['IDM_OD', 'level', 'od_coverage'].includes(c.key) ? 'num' : ''} ${c.cls || ''}" aria-sort="${aria}">
        <button type="button" class="sort" data-sort="${esc(c.key)}">${esc(c.label)}<span class="arrow" aria-hidden="true">${on ? (f.dir < 0 ? '↓' : '↑') : '↕'}</span></button>
        ${c.term ? info(c.term) : ''}</th>`;
    }).join('');
  };

  const draw = () => {
    save('idm.filters2', JSON.stringify(f));
    fillSelects();
    drawHead();
    const rows = sortRows(items.filter(r => matches(r, f)), f);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    f.page = Math.min(Math.max(1, f.page || 1), pages);
    const anyFilter = f.q || f.oblast || f.type || f.size || f.war || f.level || f.complete || f.preset;
    document.getElementById('count').textContent = `${fInt(rows.length)} з ${fInt(items.length)} ${plural(items.length, 'громади', 'громад', 'громад')}`;
    document.getElementById('reset').hidden = !anyFilter;
    const cols = visibleCols();
    document.getElementById('rows').innerHTML = rows.slice((f.page - 1) * PAGE, f.page * PAGE).map(r => `
      <tr class="clickable" data-id="${esc(r.katottg)}">
        <td class="sel"><input type="checkbox" data-cmp="${esc(r.katottg)}" aria-label="Додати «${esc(r.hromada)}» до порівняння" ${state.compare.includes(r.katottg) ? 'checked' : ''}></td>
        ${cols.map(c => cell(r, c, list.allOD)).join('')}</tr>`).join('')
      || `<tr><td colspan="${cols.length + 1}"><div class="empty"><h2>Нічого не знайдено</h2>
        <p class="muted">Жодна громада не відповідає вибраним умовам. Спробуйте інший пошук або <button type="button" class="btn link" data-reset>скиньте фільтри</button>.</p></div></td></tr>`;
    const pg = [];
    if (pages > 1) {
      const btn = (p, label = p, extra = '') => `<button type="button" class="btn" data-page="${p}" ${p === f.page ? 'aria-current="page"' : ''} ${extra}>${label}</button>`;
      pg.push(btn(Math.max(1, f.page - 1), '← Попередня', f.page === 1 ? 'disabled' : ''));
      const show = new Set([1, pages, f.page - 1, f.page, f.page + 1].filter(p => p >= 1 && p <= pages));
      let last = 0;
      for (const p of [...show].sort((a, b) => a - b)) { if (p - last > 1) pg.push('<span class="muted">…</span>'); pg.push(btn(p)); last = p; }
      pg.push(btn(Math.min(pages, f.page + 1), 'Наступна →', f.page === pages ? 'disabled' : ''));
      pg.push(`<span class="small muted">по ${PAGE} на сторінці</span>`);
    }
    document.getElementById('pager').innerHTML = pg.join('');
    drawCompareBar();
  };
  const drawCompareBar = () => {
    const n = state.compare.length, b = document.getElementById('go-compare');
    b.hidden = n < 1;
    b.textContent = `Порівняти вибрані (${n})`;
    b.disabled = n < 2;
    document.getElementById('cmp-hint').textContent = n === 0 ? 'Позначте 2–4 громади, щоб порівняти їх' : n === 1 ? 'Позначте ще щонайменше одну' : n >= 4 ? 'Вибрано максимум — 4 громади' : '';
  };
  const reset = () => { Object.assign(f, { ...DEFAULT_FILTERS, sort: f.sort, dir: f.dir }); document.getElementById('q').value = ''; document.getElementById('complete').checked = false; draw(); };

  let t;
  document.getElementById('q').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value; f.page = 1; draw(); }, 150); });
  for (const id of ['oblast', 'type', 'size', 'war', 'level']) document.getElementById(id)?.addEventListener('change', e => { f[id] = e.target.value; f.page = 1; draw(); });
  document.getElementById('complete').addEventListener('change', e => { f.complete = e.target.checked; f.page = 1; draw(); });
  document.getElementById('reset').addEventListener('click', reset);
  app.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
    const p = PRESETS.find(x => x.id === b.dataset.preset);
    f.preset = f.preset === p.id ? '' : p.id;
    if (f.preset && p.sort) [f.sort, f.dir] = p.sort;
    f.page = 1;
    draw();
  }));
  const colsBtn = document.getElementById('cols-btn'), colsMenu = document.getElementById('cols-menu');
  colsBtn.addEventListener('click', () => { colsMenu.hidden = !colsMenu.hidden; colsBtn.setAttribute('aria-expanded', String(!colsMenu.hidden)); });
  document.addEventListener('click', e => { if (!e.target.closest('.colmenu') && !colsMenu.hidden) { colsMenu.hidden = true; colsBtn.setAttribute('aria-expanded', 'false'); } });
  colsMenu.addEventListener('change', e => {
    const k = e.target.dataset.col;
    if (e.target.checked) state.cols.add(k); else state.cols.delete(k);
    save('idm.cols', JSON.stringify([...state.cols]));
    draw();
  });
  document.getElementById('head').addEventListener('click', e => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    const k = b.dataset.sort, c = COLUMNS.find(x => x.key === k);
    if (f.sort === k) f.dir = -f.dir;
    else { f.sort = k; f.dir = c.type === 'num' && !c.asc ? -1 : 1; }
    draw();
  });
  document.getElementById('pager').addEventListener('click', e => {
    const b = e.target.closest('[data-page]');
    if (!b || b.disabled) return;
    f.page = Number(b.dataset.page);
    draw();
    app.querySelector('.table-wrap').scrollTo({ top: 0 });
    app.querySelector('.toolbar').scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  document.getElementById('rows').addEventListener('click', e => {
    if (e.target.closest('[data-reset]')) { reset(); return; }
    const cb = e.target.closest('[data-cmp]');
    if (cb) {
      if (!toggleCompare(cb.dataset.cmp, cb.checked)) { cb.checked = false; document.getElementById('cmp-hint').textContent = 'Можна порівнювати не більше 4 громад'; return; }
      drawCompareBar();
      return;
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr && !e.target.closest('a, button, input')) location.hash = `#/h/${encodeURIComponent(tr.dataset.id)}`;
  });
  const exportTable = () => {
    const rows = sortRows(items.filter(r => matches(r, f)), f), cols = visibleCols();
    return { header: ['Код КАТОТТГ', ...cols.map(exportLabel)], rows: rows.map(r => [r.katottg, ...cols.map(c => exportValue(r, c))]) };
  };
  const fileBase = () => `hromady_${[f.oblast, f.type, f.preset].filter(Boolean).join('_') || 'usi'}_${new Date().toISOString().slice(0, 10)}`;
  document.getElementById('exp-csv').addEventListener('click', () => {
    const t = exportTable();
    downloadBlob(new Blob([csvText(t.header, t.rows)], { type: 'text/csv;charset=utf-8' }), `${fileBase()}.csv`);
  });
  document.getElementById('exp-xlsx').addEventListener('click', async e => {
    const b = e.currentTarget, t = exportTable();
    b.disabled = true; b.textContent = 'Готую…';
    try {
      const res = await fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: fileBase(), sheet: 'Громади', ...t, notes: exportNotes(meta, list, visibleCols()) }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      downloadBlob(await res.blob(), `${fileBase()}.xlsx`);
    } catch (err) { alert(`Не вдалося сформувати XLSX: ${err.message}`); }
    b.disabled = false; b.textContent = 'Завантажити XLSX';
  });
  document.getElementById('go-compare').addEventListener('click', () => { location.hash = `#/porivniannia/${state.compare.map(encodeURIComponent).join(',')}`; });
  draw();
}

// ------------------------------------------------------------------ профіль громади

/** Показники, за якими громада найсильніша і найслабша (нормовані значення). */
function strengths(r, meta) {
  const known = meta.indicators.filter(i => isNum(r.norm[i.code])).map(i => ({ i, z: r.norm[i.code], m: r.oblast_median.norm[i.code] }));
  const sorted = known.slice().sort((a, b) => b.z - a.z);
  const k = Math.min(3, Math.floor(sorted.length / 2));
  return { top: sorted.slice(0, k), bottom: sorted.slice(-k).reverse(), n: known.length };
}

function summarySentence(r, list) {
  if (!isNum(r.IDM_OD)) return r.od_insufficient ? `Скринінговий індекс не порахований — ${esc(odMissing(r))}.` : `Скринінговий індекс для цієї громади не порахований: ${esc(whyMissing(r, 'C1'))}; ${esc(whyMissing(r, 'O3'))}.`;
  const items = list.items, type = hType(r);
  const pO = below(r.IDM_OD, items.filter(x => x.oblast === r.oblast).map(x => x.IDM_OD));
  const pT = below(r.IDM_OD, items.filter(x => hType(x) === type).map(x => x.IDM_OD));
  const pA = below(r.IDM_OD, list.allOD);
  const parts = [];
  if (pO !== null) parts.push(`${fPctile(pO)} громад області`);
  if (pT !== null && type) parts.push(`${fPctile(pT)} ${TYPE_PLURAL[type] || type} громад країни`);
  else if (pA !== null) parts.push(`${fPctile(pA)} громад країни`);
  const word = pA >= 0.75 ? 'високий' : pA >= 0.4 ? 'середній' : 'низький';
  return `Скринінговий індекс <b>${nf(r.IDM_OD)}</b> — ${word} рівень: вище, ніж у ${parts.join(' та ')}.`
    + (r.od_coverage < 1 ? ` <span class="muted">Порахований не з усіх показників (повнота ${fPct(r.od_coverage)}).</span>` : '');
}

function pctBars(r, list) {
  const items = list.items, type = hType(r);
  const groups = [
    ['усіх громад країни', list.allOD],
    [`громад області`, items.filter(x => x.oblast === r.oblast).map(x => x.IDM_OD)],
    type ? [`${TYPE_PLURAL[type] || type} громад країни`, items.filter(x => hType(x) === type).map(x => x.IDM_OD)] : null,
  ].filter(Boolean);
  return groups.map(([label, xs]) => {
    const p = below(r.IDM_OD, xs);
    return `<div class="pct-row"><div class="small">Серед ${label}<div class="def">${xs.filter(isNum).length} громад з індексом</div></div>
      <div class="bar" role="img" aria-label="${p === null ? 'немає даних' : fPctile(p)}">${p === null ? '' : `<i style="width:${p * 100}%;background:${seqColor(p)}"></i>`}<b style="left:calc(50% - 1px)" title="Середина групи (медіана)"></b></div>
      <div class="val">${p === null ? '—' : fPctile(p)}</div></div>`;
  }).join('') + '<p class="xs muted">Відсоток — частка громад групи з нижчим індексом. Риска посередині — медіана: правіше від неї — краще за половину громад.</p>';
}

/** «Схожі громади»: той самий тип і розмір (населення 2022) в області або, якщо таких мало, у країні. */
function similarCard(r, list) {
  const s = r.similar;
  if (!s) return '';
  const group = `${s.front === 2 ? 'окупованих ' : s.front === 1 ? 'прифронтових ' : s.front === 0 ? 'тилових ' : ''}${TYPE_PLURAL[s.type] || ''} громад з населенням ${s.size} ${s.scope === 'oblast' ? `у ${String(r.oblast).replace(/ька$/, 'ькій')} області` : 'в Україні'}`;
  const closest = s.items.slice().filter(x => isNum(x.IDM_OD) && isNum(r.IDM_OD)).sort((a, b) => Math.abs(a.IDM_OD - r.IDM_OD) - Math.abs(b.IDM_OD - r.IDM_OD)).slice(0, 3);
  return `<div class="card mt"><div class="section-title" style="margin:0 0 8px"><h2>Схожі громади ${info('X_SIZE')}</h2>
      ${closest.length ? `<a class="btn" href="#/porivniannia/${[r.katottg, ...closest.map(x => x.katottg)].map(encodeURIComponent).join(',')}">Порівняти з ${closest.length} найближчими за індексом</a>` : ''}</div>
    <p class="small">${s.n} ${esc(group)}${isNum(r.IDM_OD) ? `: вище індекс у ${s.better}, медіана групи ${isNum(s.median_IDM_OD) ? nf(s.median_IDM_OD) : '—'} (у громади ${nf(r.IDM_OD)}).` : '.'}</p>
    ${s.items.length ? `<div class="table-wrap"><table><thead><tr><th>Громада</th><th class="hide-sm">Область</th><th>Скринінговий індекс</th></tr></thead><tbody>
      ${s.items.map(x => `<tr><td class="name-cell"><a href="#/h/${encodeURIComponent(x.katottg)}">${esc(x.hromada)}</a></td><td class="small hide-sm">${esc(x.oblast)}</td><td style="min-width:180px">${barCell(x.IDM_OD)}</td></tr>`).join('')}
    </tbody></table></div><p class="xs muted">Показано до 8 громад групи з найвищим індексом. Населення — оцінка Держстату на 01.01.2022.</p>` : ''}</div>`;
}

/** Рекомендації: найслабші OD-показники відносно цілі (1,0) і медіани громад того самого типу в області. */
function recommendations(r, meta) {
  const peer = r.peer_median || {};
  const groupName = `${TYPE_PLURAL[hType(r)] || ''} громад ${String(r.oblast).replace(/ька$/, 'ької')} області`.replace(/^ /, '');
  const od = meta.indicators.filter(i => i.source === 'OD' && i.index !== false && i.actions?.length);
  const cand = od.map(i => {
    const z = r.norm[i.code], pm = peer.norm?.[i.code];
    const missing = !isNum(z);
    // слабкий: немає даних, нижче за медіану групи або нижче за половину шкали
    const weak = missing || (isNum(pm) && z < pm) || z < 0.5;
    return { i, z, pm, missing, weak, gap: missing ? 1 : 1 - z, behind: isNum(pm) && isNum(z) ? pm - z : 0 };
  }).filter(x => x.weak).sort((a, b) => b.behind - a.behind || b.gap - a.gap).slice(0, 2);
  if (!cand.length) return `<div class="card mt"><h2>Що зробити</h2><p class="small muted">За всіма показниками з відкритих даних громада не нижча за медіану ${esc(groupName)} і має щонайменше половину шкали. Наступний крок — анкета самооцінки, щоб побачити організаційні й технологічні сторони.</p></div>`;
  return `<div class="card mt"><h2>Що зробити: ${cand.length === 1 ? 'один пріоритет' : 'два пріоритети'}</h2>
    <p class="xs muted">Найслабші показники з відкритих даних — порівняно з ціллю (1,0 за шкалою 0–1) і з медіаною ${esc(groupName)} (${peer.n ?? 0} громад).</p>
    <div class="grid two" style="gap:12px">${cand.map(x => `<div>
      <div class="ind-name">${esc(x.i.short_name || x.i.name)} ${info(x.i.code)}</div>
      <p class="small" style="margin:4px 0">${valueOrWhy(r, x.i.code, r.raw[x.i.code])}${isNum(x.z) ? ` · ${nf(x.z)} за шкалою 0–1` : ''}${isNum(x.pm) ? ` · медіана групи ${nf(x.pm)}` : ''}</p>
      <ul class="small" style="margin:6px 0 0;padding-left:18px">${x.i.actions.map(a => `<li>${esc(a)}</li>`).join('')}</ul></div>`).join('')}</div></div>`;
}

async function renderProfile(id) {
  setNav('hromady');
  const [meta, list] = await Promise.all([getMeta(), getList()]);
  let r;
  try { r = await api(`/api/hromadas/${encodeURIComponent(id)}`); } catch (e) {
    if (e.status !== 404 && e.status !== 400) throw e;
    app.innerHTML = `<p class="crumbs"><a href="#/hromady">← Громади</a></p><div class="card empty"><h2>Громаду не знайдено</h2>
      <p class="muted">${esc(e.message)}</p></div>`;
    return;
  }
  pushRecent(r.katottg);
  const med = r.oblast_median;
  const subs = Object.entries(meta.subindices);
  const OD = meta.indicators.filter(i => i.source === 'OD');
  const type = hType(r);
  const sw = strengths(r, meta);
  const inCmp = state.compare.includes(r.katottg);
  const nHidden = meta.indicators.filter(i => i.source !== 'OD' && !isNum(r.raw[i.code])).length;

  const subBars = subs.map(([code, s]) => `
    <div class="sub-row"><div><b>${esc(s.name)}</b> ${info(code)}</div>
      ${bar(r.subindices[code].score, med.subindices[code])}
      <div class="val">${isNum(r.subindices[code].score) ? nf(r.subindices[code].score) : '—'}</div></div>`).join('');

  const indRows = subs.map(([code, s]) => {
    const inds = meta.indicators.filter(i => i.subindex === code);
    const allEmpty = inds.every(i => !isNum(r.raw[i.code]) && i.source !== 'OD');
    return `<tr class="group${allEmpty ? ' nodata' : ''}"><td colspan="4">${esc(s.name)}</td></tr>` + inds.map(i => `
      <tr${!isNum(r.raw[i.code]) && i.source !== 'OD' ? ' class="nodata"' : ''}><td><div class="ind-name">${esc(i.short_name || i.name)} ${info(i.code)} ${codeTag(i.code)}${ctxBadge(i)}</div><div class="def">${esc(i.plain || i.definition)}</div></td>
        <td>${valueOrWhy(r, i.code, r.raw[i.code])}${isNum(med.raw[i.code]) ? `<div class="def">медіана області: ${fmtInd(i.code, med.raw[i.code])}</div>` : ''}</td>
        <td style="min-width:150px">${isNum(r.norm[i.code]) ? barCell(r.norm[i.code], med.norm[i.code]) : '<span class="muted">—</span>'}</td>
        <td class="small">${srcBadge(i.source)}${i.source_url ? `<div class="def"><a href="${esc(i.source_url)}" target="_blank" rel="noopener">${esc(new URL(i.source_url).host)}</a></div>` : ''}</td></tr>`).join('');
  }).join('');

  const swItem = x => `<li><div class="ind-name">${esc(x.i.short_name || x.i.name)} ${info(x.i.code)}</div>
    <div class="small">${valueOrWhy(r, x.i.code, r.raw[x.i.code])} · ${nf(x.z)} за шкалою 0–1${isNum(x.m) ? `, медіана області ${nf(x.m)}` : ''}</div>
    <div class="def">${esc(x.i.why || '')}</div></li>`;

  const dg = r.datagov;
  const matchLabel = { auto: ['ok', 'знайдено автоматично'], manual: ['ok', 'вказано вручну'], none: ['bad', 'ради немає на порталі'], ambiguous: ['bad', 'неоднозначно, потрібне ручне зіставлення'] }[dg.match];
  const orgList = dg.orgs.length ? `<ul class="orgs">${dg.orgs.map(o => `<li><a href="https://data.gov.ua/organization/${encodeURIComponent(o)}" target="_blank" rel="noopener">${esc(o)}</a></li>`).join('')}</ul>` : '';
  const ctx = r.context;

  app.innerHTML = `
    <p class="crumbs"><a href="#/hromady">← Громади</a>${r.oblast ? ` · <a href="#/hromady" id="crumb-oblast">${esc(r.oblast)} область</a>` : ''}</p>
    <div class="profile-head">
      <div><h1>${esc(r.hromada || r.katottg)}</h1>
        <div class="meta">${[type ? `${esc(type)} громада` : '', esc([r.raion && `${r.raion} район`, r.oblast && `${r.oblast} область`].filter(Boolean).join(', ')),
          isNum(r.year) ? `дані за ${r.year} рік` : '', `<span class="xs">КАТОТТГ ${esc(r.katottg)}</span>`].filter(Boolean).join(' · ')}</div>
        <p class="lead">${summarySentence(r, list)}</p></div>
      <div class="actions">${isNum(r.context.X_WAR) && r.context.X_WAR > 0 ? warBadge(r.context.X_WAR) : ''}${r.has_survey ? levelBadge(r.level, r.level_name) : ''}${r.has_survey ? `<span class="badge">${esc(r.typology)}</span>` : ''}
        <a class="btn primary" href="/report/${encodeURIComponent(r.katottg)}" target="_blank" rel="noopener">Звіт (PDF)</a>
        <button type="button" class="btn" id="cmp-toggle" aria-pressed="${inCmp}">${inCmp ? '✓ У порівнянні' : '+ До порівняння'}</button></div>
    </div>
    <div class="grid kpis mt">
      <div class="card kpi"><div class="label">Скринінговий індекс ${info('IDM_OD')}</div><div class="value">${isNum(r.IDM_OD) ? nf(r.IDM_OD) : NA}</div>
        <div class="sub">${isNum(r.IDM_OD) ? `${r.rank.IDM_OD_oblast}-е місце з ${r.oblast_total} в області · ${r.rank.IDM_OD}-е з ${r.total} у країні` : odMissing(r)}</div>
        ${r.sensitivity ? `<div class="sub" style="margin-top:6px">за різних ваг: ${r.sensitivity.rank_p05}–${r.sensitivity.rank_p95}-е місце ${stabBadge(r.sensitivity.stability)} ${info('stability')}</div>` : ''}</div>
      <div class="card kpi"><div class="label">Повнота відкритих даних ${info('od_coverage')}</div><div class="value">${isNum(r.od_coverage) ? fPct(r.od_coverage) : '0%'}</div>
        <div class="sub">${OD.filter(i => isNum(r.raw[i.code])).length} з ${OD.length} показників з реєстрів</div></div>
      ${r.has_survey ? `<div class="card kpi"><div class="label">Індекс спроможності ${info('IDM')}</div><div class="value">${isNum(r.IDM) ? nf(r.IDM) : NA}</div>
        <div class="sub">${r.rank.IDM_oblast}-е місце в області · ${r.rank.IDM}-е у країні</div></div>
      <div class="card kpi"><div class="label">Стійкість і результати ${info('IRO')}</div><div class="value">${isNum(r.IRO) ? nf(r.IRO) : NA}</div>
        <div class="sub">${isNum(med.IRO) ? `медіана області: ${nf(med.IRO)}` : 'потрібне ще опитування мешканців'}</div></div>`
      : `<div class="card kpi"><div class="label">Повний індекс IDM_TG ${info('IDM')}</div><div class="value"><span class="na">ще немає</span></div>
        <div class="sub">з’явиться разом зі стійкістю ${info('IRO')} і рівнем зрілості після <button type="button" class="btn link xs" data-scroll="anketa" style="padding:0">анкети самооцінки</button></div></div>`}
    </div>

    <div class="grid two mt">
      <div class="card"><h2>Місце серед інших громад ${info('IDM_OD')}</h2>
        ${isNum(r.IDM_OD) ? pctBars(r, list) : `<p class="muted">Порівняння можливе, коли є скринінговий індекс.</p>`}</div>
      <div class="card"><h2>Сильні сторони і що покращити</h2>
        ${sw.n >= 2 ? `<div class="grid two" style="gap:12px">
          <div><h3 style="color:var(--good)">Сильні сторони</h3><ul class="sw-list">${sw.top.map(swItem).join('')}</ul></div>
          <div><h3 style="color:var(--bad)">Що покращити</h3><ul class="sw-list">${sw.bottom.map(swItem).join('')}</ul></div></div>
          <p class="xs muted mt">За ${sw.n} показниками з наявними даними, порівняно між собою за шкалою 0–1.${r.has_survey ? '' : ' Після анкети самооцінки тут з’являться й організаційні та технологічні показники.'}</p>`
          : `<p class="muted">Для порівняння потрібні щонайменше два показники з даними.</p>`}
        ${r.weakest_subindex ? `<div class="notice mt"><b>Пріоритет дорожньої карти: ${esc(meta.subindices[r.weakest_subindex]?.name || r.weakest_subindex)}.</b><br><span class="small">${esc(meta.roadmap[r.weakest_subindex] || '')}</span></div>` : ''}
      </div>
    </div>

    ${recommendations(r, meta)}
    ${similarCard(r, list)}

    ${r.has_survey ? `<div class="card mt"><h2>Виміри зрілості</h2>${subBars}
      <div class="legend mt"><span><i style="background:var(--seq4)"></i>громада</span><span><i style="background:var(--text);opacity:.6;width:3px"></i>медіана області (${med.n} громад)</span></div></div>` : ''}

    <div class="section-title"><h2>Усі показники</h2>
      ${nHidden ? `<button type="button" class="btn" id="toggle-nodata" aria-pressed="false">Показати ще ${nHidden} ${plural(nHidden, 'показник', 'показники', 'показників')} без даних</button>` : ''}
      <div class="legend">${srcBadge('OD')} ${esc(SRC.OD.plain)} ${srcBadge('SA')} ${srcBadge('CS')}</div></div>
    ${nHidden ? `<p class="small muted">Приховано ${nHidden} ${plural(nHidden, 'показник', 'показники', 'показників')} з анкети самооцінки та опитування мешканців — для цієї громади їх ще не зібрано.</p>` : ''}
    <div class="table-wrap"><table id="ind-table" class="${nHidden ? 'hide-nodata' : ''}">
      <thead><tr><th>Показник</th><th>Значення</th><th>За шкалою 0–1 <span class="muted">(риска — медіана області)</span></th><th>Джерело</th></tr></thead>
      <tbody>${indRows}</tbody></table></div>

    <div class="grid two mt">
      <div class="card"><h2>Розташування</h2><div id="loc-map" class="map-small"></div>
        <p class="xs muted">Колір — скринінговий індекс громад області; червоний контур — ${esc(r.hromada)}. <a href="#/mapa" id="loc-open">Відкрити на великій мапі</a></p></div>
      <div class="card"><h2>Контекст громади</h2>
        <p class="xs muted">Ці дані не входять до індексу, але допомагають його тлумачити.</p>
        <dl class="facts">
          <dt>Доходи бюджету</dt><dd>${fMoney(ctx.revenues)}</dd>
          <dt>Населення ${info('X_POP')}</dt><dd>${isNum(ctx.X_POP) ? `${fInt(ctx.X_POP)} <span class="xs muted">оцінка на 01.01.2022 (довоєнна)</span>` : NA}</dd>
          <dt>Розмір ${info('X_SIZE')}</dt><dd>${esc(ctx.X_SIZE || '') || NA}</dd>
          <dt>Доходи на мешканця ${info('X_REV_PC')}</dt><dd>${isNum(ctx.X_REV_PC) ? `≈${fInt(ctx.X_REV_PC)} грн <span class="xs muted">наближено</span>` : NA}</dd>
          <dt>Статус території ${info('X_WAR')}</dt><dd>${isNum(ctx.X_WAR) ? `${warBadge(ctx.X_WAR)}${ctx.X_WAR_date ? ` <span class="xs muted" title="${esc(ctx.X_WAR_source || '')}">наказ №376, редакція ${esc(ctx.X_WAR_date.split('-').reverse().join('.'))}</span>` : ''}` : NA}</dd>
          ${isNum(ctx.X_MDT) ? `<dt>Індекс Мінцифри</dt><dd>${fRaw(ctx.X_MDT)}</dd>` : ''}
        </dl></div>
      <div class="card"><h2>Зіставлення з реєстрами</h2>
        <dl class="facts">
          <dt>data.gov.ua</dt><dd>${matchLabel ? `<span class="badge ${matchLabel[0]}">${matchLabel[1]}</span>` : NA}${isNum(dg.orgs_count) ? ` · організацій: ${dg.orgs_count}` : ''}</dd>
          <dt>Prozorro</dt><dd>${r.prozorro?.match ? `${r.prozorro.match === 'none' ? '<span class="badge bad">замовника не знайдено</span>' : '<span class="badge ok">знайдено</span>'}${isNum(r.prozorro.n_index) ? ` · закупівель за рік: ${fInt(r.prozorro.n_index)}` : ''}${isNum(r.prozorro.coverage) ? ` · завантажено ${fPct(r.prozorro.coverage)}` : ''}` : NA}</dd>
          <dt>ЄДРПОУ розпорядників</dt><dd>${(r.ids.edrpou || r.prozorro?.edrpou) ? `${esc(String(r.ids.edrpou || r.prozorro.edrpou).split(';').join(', '))}${r.ids.edrpou ? '' : ' <span class="xs muted">(знайдено автоматично)</span>'}` : NA}</dd>
          <dt>Код бюджету</dt><dd>${r.ids.budget_code ? `<code>${esc(r.ids.budget_code)}</code>` : NA}</dd>
        </dl>${orgList}</div>
    </div>

    <div class="section-title" id="anketa"><h2>Дії</h2></div>
    <div class="grid two">
      <div class="card"><h3>Анкета самооцінки</h3>
        <p class="small muted">Завантажте анкету для CDTO громади, заповніть жовті клітинки й надішліть файл назад. Після цього з'являться індекс спроможності, стійкість, рівень і тип.</p>
        <div class="actions">
          <a class="btn" href="/api/hromadas/${encodeURIComponent(r.katottg)}/template">Завантажити анкету (Excel)</a>
          <label class="btn primary" tabindex="0">Надіслати заповнену<input type="file" id="survey" accept=".xlsx" hidden></label>
        </div>
        <p class="small" id="survey-msg" aria-live="polite"></p>
      </div>
    </div>`;

  createMap(document.getElementById('loc-map'), { ...mapMetric('IDM_OD'), items: list.items, interactive: false, oblast: r.oblast, highlight: r.katottg, onClick: goProfile, label: `Розташування громади ${r.hromada}` })
    .catch(e => { document.getElementById('loc-map').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; });
  document.getElementById('loc-open').addEventListener('click', () => { state.mapFocus = r.katottg; state.filters.oblast = r.oblast; });
  document.getElementById('toggle-nodata')?.addEventListener('click', e => {
    const t = document.getElementById('ind-table'), show = t.classList.toggle('hide-nodata') === false;
    e.currentTarget.setAttribute('aria-pressed', String(show));
    e.currentTarget.textContent = show ? 'Сховати показники без даних' : `Показати ще ${nHidden} ${plural(nHidden, 'показник', 'показники', 'показників')} без даних`;
  });
  document.getElementById('crumb-oblast')?.addEventListener('click', () => { state.filters = { ...DEFAULT_FILTERS, oblast: r.oblast }; });
  document.getElementById('cmp-toggle').addEventListener('click', e => {
    const on = !state.compare.includes(r.katottg);
    if (!toggleCompare(r.katottg, on)) { e.currentTarget.textContent = 'Уже вибрано 4 громади'; return; }
    e.currentTarget.textContent = on ? '✓ У порівнянні' : '+ До порівняння';
    e.currentTarget.setAttribute('aria-pressed', String(on));
  });
  app.querySelector('label.btn[tabindex]')?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); document.getElementById('survey').click(); } });

  document.getElementById('survey')?.addEventListener('change', async e => {
    const file = e.target.files[0];
    const msg = document.getElementById('survey-msg');
    if (!file) return;
    msg.textContent = 'Надсилаю…';
    try {
      const res = await api(`/api/hromadas/${encodeURIComponent(r.katottg)}/survey`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() });
      msg.textContent = `Анкету збережено: заповнено ${res.filled} з ${res.total} індикаторів. Оновлюю…`;
      state.list = null;
      setTimeout(route, 600);
    } catch (err) { msg.textContent = `Помилка: ${err.message}`; }
  });

}

// ------------------------------------------------------------------ мапа

async function renderMapPage() {
  setNav('mapa');
  const [meta, list] = await Promise.all([getMeta(), getList()]);
  const items = list.items, f = state.filters;
  const oblasts = [...new Set(items.map(r => r.oblast).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk'));
  const metricId = load('idm.mapMetric') || 'IDM_OD';
  const byName = new Map(items.map(r => [`${r.hromada} (${r.oblast})`, r.katottg]));
  app.innerHTML = `
    <div class="section-title" style="margin-top:0"><h1>Мапа громад</h1><span class="small muted">Наведіть на громаду, щоб побачити значення; клацніть, щоб відкрити профіль.</span></div>
    <div class="card"><div class="filters">
      <label class="field"><span>Показник</span><select id="m-metric">${MAP_METRICS.map(m => `<option value="${m.id}"${m.id === metricId ? ' selected' : ''}>${esc(m.title)}</option>`).join('')}</select></label>
      <span id="m-info" style="margin-bottom:8px"></span>
      <label class="field"><span>Область</span><select id="m-oblast"><option value="">Уся країна</option>${oblasts.map(o => `<option${o === f.oblast ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <label class="field grow"><span>Знайти громаду</span><input id="m-search" list="m-options" placeholder="Почніть вводити назву"></label>
      <datalist id="m-options">${items.map(r => `<option value="${esc(`${r.hromada} (${r.oblast})`)}"></option>`).join('')}</datalist>
    </div></div>
    <div class="map-layout mt">
      <div class="card"><div id="big-map"><p class="muted">Завантаження мапи…</p></div>
        <p class="xs muted" style="margin-top:6px">Колесо миші або кнопки +/− — масштаб, перетягування — зсув, подвійне клацання — наблизити. Сірим залито території поза переліком громад (АР Крим, Київ, Севастополь).</p></div>
      <div class="card" id="m-panel"><h2>Громада</h2><p class="small muted">Виберіть громаду на мапі або через пошук.</p></div>
    </div>
    <p class="xs muted mt" id="m-source"></p>`;
  const panel = document.getElementById('m-panel');
  const showPanel = k => {
    const r = items.find(x => x.katottg === k);
    if (!r) return;
    panel.innerHTML = `<h2>${esc(r.hromada)}</h2><p class="small muted">${esc(hType(r))} громада · ${esc(r.oblast)} область</p>
      <p class="small" style="margin-bottom:4px">Скринінговий індекс ${info('IDM_OD')}</p>${idxCell(r.IDM_OD, list.allOD)}
      <dl class="kv small mt">${['C1', 'C6', 'O3', 'C4', 'O6', 'T6'].map(c => `<div><dt>${esc(tName(c))} ${info(c)}</dt><dd>${fmtInd(c, r.raw?.[c]) ?? `<span class="muted" style="font-weight:400" title="${esc(whyMissing(r, c))}">немає даних</span>`}${provisional(r, c)}</dd></div>`).join('')}
        <div><dt>Місце в області</dt><dd>${isNum(r.rank_OD_oblast) ? `${r.rank_OD_oblast}-е` : '—'}</dd></div><div><dt>Повнота даних ${info('od_coverage')}</dt><dd>${completeness(r)}</dd></div></dl>
      <div class="actions mt"><a class="btn primary" href="#/h/${encodeURIComponent(r.katottg)}">Відкрити профіль</a>
        <button type="button" class="btn" id="m-cmp">${state.compare.includes(r.katottg) ? '✓ У порівнянні' : '+ До порівняння'}</button></div>`;
    document.getElementById('m-cmp').addEventListener('click', e => {
      const on = !state.compare.includes(r.katottg);
      if (toggleCompare(r.katottg, on)) e.currentTarget.textContent = on ? '✓ У порівнянні' : '+ До порівняння';
    });
  };
  const setInfo = id => { document.getElementById('m-info').innerHTML = info(mapMetric(id).term); };
  setInfo(metricId);
  let map;
  try {
    map = await createMap(document.getElementById('big-map'), {
      ...mapMetric(metricId), items, oblast: f.oblast || '', label: 'Мапа громад України',
      onClick: k => { map.focusHromada(k, { zoom: false }); showPanel(k); },
    });
  } catch (e) { document.getElementById('big-map').innerHTML = `<div class="empty"><p class="muted">${esc(e.message)}</p></div>`; return; }
  const src = map.source;
  if (src) document.getElementById('m-source').innerHTML = `Межі громад: <a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.name)}</a>, стан на ${esc(src.valid_on)}, ліцензія ${esc(src.license)}.`;
  if (state.mapFocus) { map.focusHromada(state.mapFocus); showPanel(state.mapFocus); state.mapFocus = null; }
  if (state.mapHighlight?.length) {
    // вибрані в «Порівнянні» громади: контури їхніми кольорами
    map.focusOblast('');
    map.highlightMany(state.mapHighlight, ['--h1', '--h2', '--h3', '--h4'].map(v => getComputedStyle(document.documentElement).getPropertyValue(v).trim()));
    showPanel(state.mapHighlight[0]);
    state.mapHighlight = null;
  }
  document.getElementById('m-metric').addEventListener('change', e => { save('idm.mapMetric', e.target.value); setInfo(e.target.value); map.setMetric(mapMetric(e.target.value)); });
  document.getElementById('m-oblast').addEventListener('change', e => {
    f.oblast = e.target.value; f.page = 1;
    save('idm.filters2', JSON.stringify(f)); // той самий фільтр області, що й у переліку «Громади»
    map.focusOblast(f.oblast);
  });
  document.getElementById('m-search').addEventListener('change', e => {
    const k = byName.get(e.target.value);
    if (k) { map.focusHromada(k); showPanel(k); }
  });
}

// ------------------------------------------------------------------ порівняння

const HCOLORS = ['var(--h1)', 'var(--h2)', 'var(--h3)', 'var(--h4)'];
const normq = s => String(s ?? '').toLowerCase().replace(/[’ʼ'`ʹ"«»]/g, '').replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim();
const cmpHash = ids => (ids.length ? `#/porivniannia/${ids.map(encodeURIComponent).join(',')}` : '#/porivniannia/');
const CMP_OD = ['IDM_OD', 'C1', 'C6', 'O3', 'C4', 'O6', 'T6'];

function loadRecent() { return parseJson(load('idm.recent'), []).filter(x => typeof x === 'string'); }
function pushRecent(id) {
  const r = [id, ...loadRecent().filter(x => x !== id)].slice(0, 8);
  save('idm.recent', JSON.stringify(r));
}

/** Пошук громад для порівняння: назва, область, тип; без урахування регістру й апострофів. */
function comboSearch(items, q, exclude) {
  const n = normq(q);
  if (!n) return [];
  const starts = [], has = [];
  for (const r of items) {
    if (exclude.has(r.katottg)) continue;
    const name = normq(r.hromada);
    if (name.startsWith(n)) starts.push(r);
    else if (name.includes(n) || normq(`${r.hromada} ${r.oblast}`).includes(n)) has.push(r);
    if (starts.length >= 12) break;
  }
  return [...starts, ...has].slice(0, 12);
}

/** Поле вибору громади з власним випадним списком (клавіатура: ↑↓ Enter Esc). */
function combo(el, items, exclude, onPick, placeholder = 'Почніть вводити назву громади') {
  el.innerHTML = `<div class="combo"><input type="search" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${el.id}-list" placeholder="${esc(placeholder)}" autocomplete="off" style="width:100%">
    <ul class="combo-list" id="${el.id}-list" role="listbox" hidden></ul></div>`;
  const input = el.querySelector('input'), ul = el.querySelector('ul');
  let opts = [], cur = -1;
  const close = () => { ul.hidden = true; input.setAttribute('aria-expanded', 'false'); cur = -1; };
  const draw = () => {
    opts = comboSearch(items, input.value, exclude);
    ul.innerHTML = opts.length ? opts.map((r, k) => `<li role="option" id="${el.id}-o${k}" data-k="${k}" aria-selected="${k === cur}">
        <span>${esc(r.hromada)}</span><span class="sub">${esc(r.oblast)} обл. · ${esc(hType(r))}${r.X_SIZE ? ` · ${esc(r.X_SIZE)}` : ''}</span>
        <span class="ix">${isNum(r.IDM_OD) ? nf(r.IDM_OD) : '—'}</span></li>`).join('')
      : `<li class="empty-li">Нічого не знайдено</li>`;
    ul.hidden = !input.value.trim(); input.setAttribute('aria-expanded', String(!ul.hidden));
    if (cur >= 0) input.setAttribute('aria-activedescendant', `${el.id}-o${cur}`); else input.removeAttribute('aria-activedescendant');
  };
  input.addEventListener('input', () => { cur = -1; draw(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); cur = Math.min(opts.length - 1, cur + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cur = Math.max(0, cur - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = opts[cur >= 0 ? cur : 0]; if (r) { close(); onPick(r); } }
    else if (e.key === 'Escape') close();
  });
  ul.addEventListener('mousedown', e => { const li = e.target.closest('li[data-k]'); if (li) { e.preventDefault(); close(); onPick(opts[Number(li.dataset.k)]); } });
  input.addEventListener('blur', () => setTimeout(close, 120));
  return input;
}

/** Згруповані горизонтальні смуги: показники × громади (нормовані 0–1), еталон — риска. */
function compareChart(recs, bench, meta, colors) {
  const rows = CMP_OD.map(code => ({ code, name: code === 'IDM_OD' ? 'Скринінговий індекс' : tName(code) }));
  const n = recs.length, barH = 14, gap = 3, groupH = n * (barH + gap) + 18, labW = 210, W = 760, valW = 52;
  const H = rows.length * groupH + 10;
  const sx = v => labW + Math.max(0, Math.min(1, v)) * (W - labW - valW);
  const norm = (r, code) => (code === 'IDM_OD' ? r.IDM_OD : r.norm?.[code]);
  const raw = (r, code) => (code === 'IDM_OD' ? (isNum(r.IDM_OD) ? nf(r.IDM_OD) : 'немає даних') : (fmtInd(code, r.raw?.[code]) ?? 'немає даних'));
  const parts = rows.map((row, gi) => {
    const y0 = gi * groupH + 4;
    const b = bench ? norm(bench.data, row.code) : null;
    return `<text class="lbl" x="0" y="${y0 + 12}">${esc(row.name)}</text>
      <line x1="${labW}" x2="${W - valW}" y1="${y0 + groupH - 6}" y2="${y0 + groupH - 6}" stroke="${colors.border}"/>
      ${recs.map((r, k) => {
        const v = norm(r, row.code), y = y0 + 18 + k * (barH + gap);
        const tip = `${r.hromada}: ${raw(r, row.code)}${isNum(v) && row.code !== 'IDM_OD' ? ` (${nf(v)} за шкалою 0–1)` : ''}`;
        return isNum(v)
          ? `<g><title>${esc(tip)}</title><rect x="${labW}" y="${y}" width="${Math.max(2, sx(v) - labW)}" height="${barH}" rx="4" fill="${colors.h[k]}"/>
             <text class="val" x="${sx(v) + 6}" y="${y + barH - 3}">${nf(v)}</text></g>`
          : `<g><title>${esc(tip)}</title><text class="val" x="${labW + 4}" y="${y + barH - 3}" opacity=".6">немає даних</text></g>`;
      }).join('')}
      ${isNum(b) ? `<g><title>${esc(`${bench.label}: ${nf(b)}`)}</title><line x1="${sx(b)}" x2="${sx(b)}" y1="${y0 + 14}" y2="${y0 + groupH - 8}" stroke="${colors.text}" stroke-width="2" stroke-dasharray="3 3"/></g>` : ''}`;
  }).join('');
  return `<svg class="cmpchart" id="cmp-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Порівняння громад за скринінговим індексом і показниками з відкритих даних">
    <rect width="${W}" height="${H}" fill="${colors.surface}"/>${parts}</svg>`;
}

async function renderCompare(arg) {
  setNav('compare');
  const [meta, list] = await Promise.all([getMeta(), getList()]);
  const ids = (arg !== undefined ? arg.split(',').map(decodeURIComponent) : state.compare).filter(Boolean).slice(0, 4);
  if (arg !== undefined) { state.compare = ids; save('idm.compare', JSON.stringify(ids)); updateCompareCount(); }
  const recs = (await Promise.all(ids.map(id => api(`/api/hromadas/${encodeURIComponent(id)}`).catch(() => null)))).filter(Boolean);
  const go = next => { location.hash = cmpHash([...new Set(next)].slice(0, 4)); };
  const byId = new Map(list.items.map(r => [r.katottg, r]));
  const oblasts = [...new Set(list.items.map(r => r.oblast).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk'));
  const oblOpts = oblasts.map(o => `<option>${esc(o)}</option>`).join('');
  const recent = loadRecent().filter(id => byId.has(id));

  const chipsHtml = recs.map((r, k) => `<span class="cmp-chip"><i class="hdot" style="background:${HCOLORS[k]}"></i>${esc(r.hromada)}
    <button type="button" data-remove="${esc(r.katottg)}" aria-label="Прибрати «${esc(r.hromada)}»">×</button></span>`).join('');
  const picker = `<div class="card">
    <label class="field"><span>${recs.length ? `Додати громаду (${recs.length} з 4)` : 'Виберіть громаду'}</span></label>
    ${recs.length < 4 ? '<div id="cmp-combo"></div>' : '<p class="small muted">Вибрано максимум — 4 громади. Приберіть одну, щоб додати іншу.</p>'}
    ${recs.length ? `<div class="cmp-chips">${chipsHtml}<button type="button" class="btn link small" id="cmp-clear">Очистити все</button></div>` : ''}
    <p class="small muted" id="cmp-msg" aria-live="polite" style="margin:8px 0 0">${recs.length === 1 ? 'Додайте ще щонайменше одну громаду — або скористайтеся «схожими» нижче.' : recs.length ? 'Посилання на цю сторінку відкриває саме це порівняння.' : ''}</p></div>`;

  // порожній стан: готові добірки
  const presets = `<div class="section-title"><h2>Швидкий старт</h2><span class="small muted">Порівняння показує індекс, місця, усі показники з відкритих даних і контекст громад поруч.</span></div>
    <div class="presets">
      <div class="card preset"><h3>Лідери країни</h3><p>Чотири громади з найвищим скринінговим індексом.</p><button type="button" class="btn primary" data-preset="top">Порівняти</button></div>
      <div class="card preset"><h3>Найбільші громади області</h3><p>Чотири громади області з найбільшим населенням (як правило, обласний центр і найбільші міста).</p>
        <select id="ps-big" aria-label="Область">${oblOpts}</select><button type="button" class="btn" data-preset="big">Порівняти</button></div>
      <div class="card preset"><h3>Громада + 3 схожі</h3><p>Виберіть громаду — додамо три найближчі за індексом серед схожих (тип, розмір, статус території).</p>
        <div id="ps-sim"></div></div>
      <div class="card preset"><h3>Лідер і аутсайдер області</h3><p>Найвищий, два середні й найнижчий індекс в області.</p>
        <select id="ps-range" aria-label="Область">${oblOpts}</select><button type="button" class="btn" data-preset="range">Порівняти</button></div>
      ${recent.length >= 2 ? `<div class="card preset"><h3>Нещодавно переглянуті</h3><p>${recent.slice(0, 4).map(id => esc(byId.get(id).hromada)).join(', ')}</p><button type="button" class="btn" data-preset="recent">Порівняти</button></div>` : ''}
    </div>`;

  let body = '';
  if (recs.length) {
    const first = recs[0];
    const benchOpts = [
      ['none', 'без еталона'],
      ['country', 'медіана країни'],
      ['oblast', `медіана: ${first.oblast} область`],
      ...(first.similar?.medians ? [['similar', `медіана схожих на «${first.hromada}»`]] : []),
    ];
    const bk = benchOpts.some(([k]) => k === state.cmpBench) ? state.cmpBench : 'none';
    const benchData = bk === 'country' ? first.country_median : bk === 'oblast' ? first.oblast_median : bk === 'similar' ? first.similar?.medians : null;
    const bench = benchData ? { label: benchOpts.find(([k]) => k === bk)[1], data: benchData } : null;
    const cs = getComputedStyle(document.documentElement);
    const colors = { h: [1, 2, 3, 4].map(k => cs.getPropertyValue(`--h${k}`).trim()), border: cs.getPropertyValue('--border').trim(), text: cs.getPropertyValue('--text').trim(), surface: cs.getPropertyValue('--surface').trim() };

    // таблиця
    const nb = bench ? 1 : 0, cols = recs.length + 1 + nb;
    const cells = (vals, fmt, { better = 1, num = false } = {}) => {
      const nums = vals.map(v => (isNum(v) ? v : null));
      const known = nums.filter(v => v !== null);
      const hi = known.length > 1 ? Math.max(...known) : null, lo = known.length > 1 ? Math.min(...known) : null;
      return nums.map((v, k) => {
        const cls = num && hi !== lo && v !== null ? (v === (better > 0 ? hi : lo) ? 'best' : v === (better > 0 ? lo : hi) ? 'worst' : '') : '';
        return `<td class="${cls}">${fmt(vals[k], k)}</td>`;
      }).join('');
    };
    const sameRow = vals => vals.length > 1 && vals.every(v => String(v) === String(vals[0]));
    const row = (label, vals, fmt, opts = {}, benchVal) => `<tr class="${sameRow(vals.map(v => (isNum(v) ? Math.round(v * 1000) : v)) ) ? 'same' : ''}"><td><div class="ind-name">${label}</div></td>${cells(vals, fmt, opts)}${nb ? `<td class="bench">${benchVal ?? '—'}</td>` : ''}</tr>`;
    const group = (title, rowsHtml) => `<tbody class="grp"><tr class="grp-head"><td colspan="${cols}"><button type="button" aria-expanded="true"><span class="chev" aria-hidden="true">▾</span>${esc(title)}</button></td></tr>${rowsHtml}</tbody>`;
    const idxCellF = v => (isNum(v) ? `<div class="barcell">${bar(v)}<span class="v">${nf(v)}</span></div>` : NA);

    const head = `<thead><tr><th>Громада</th>${recs.map((r, k) => `<th><div class="cmp-card">
        <div class="top"><i class="hdot" style="background:${HCOLORS[k]}"></i><a href="#/h/${encodeURIComponent(r.katottg)}">${esc(r.hromada)}</a>
          <button type="button" class="rm" data-remove="${esc(r.katottg)}" aria-label="Прибрати «${esc(r.hromada)}»">×</button></div>
        <span class="xs muted">${esc(hType(r))} · ${esc(r.oblast)} обл.</span>
        <span class="ix">${isNum(r.IDM_OD) ? nf(r.IDM_OD) : '—'}</span>
        <span class="xs muted">${isNum(r.rank.IDM_OD) ? `${r.rank.IDM_OD}-е місце з ${r.total}` : 'без індексу'}</span>
        ${isNum(r.context.X_WAR) && r.context.X_WAR > 0 ? warBadge(r.context.X_WAR) : ''}</div></th>`).join('')}
      ${nb ? `<th class="bench"><div class="cmp-card"><b>Еталон</b><span class="xs muted">${esc(bench.label)}</span><span class="ix">${isNum(bench.data.IDM_OD) ? nf(bench.data.IDM_OD) : '—'}</span></div></th>` : ''}</tr></thead>`;

    const indexRows = [
      row(`Скринінговий індекс ${info('IDM_OD')}`, recs.map(r => r.IDM_OD), idxCellF, { num: true }, isNum(bench?.data.IDM_OD) ? nf(bench.data.IDM_OD) : null),
      row(`Відхилення від медіани схожих ${info('X_SIZE')}`, recs.map(r => (isNum(r.IDM_OD) && isNum(r.similar?.median_IDM_OD) ? r.IDM_OD - r.similar.median_IDM_OD : null)),
        v => (isNum(v) ? `<span class="dev ${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${nf(v)} до медіани</span>` : '—'), { num: true }),
      row('Місце в країні', recs.map(r => r.rank.IDM_OD), v => (isNum(v) ? `${v}-е` : '—'), { num: true, better: -1 }),
      row(`Діапазон місць за різних ваг ${info('stability')}`, recs.map(r => (r.sensitivity ? `${r.sensitivity.rank_p05}–${r.sensitivity.rank_p95}` : '—')),
        (v, k) => (recs[k].sensitivity ? `${v} ${stabBadge(recs[k].sensitivity.stability)}` : '—')),
      row(`Повнота даних ${info('od_coverage')}`, recs.map(r => r.od_coverage), v => (isNum(v) ? fPct(v) : '0%'), { num: true }, isNum(bench?.data.od_coverage) ? fPct(bench.data.od_coverage) : null),
      ...(recs.some(r => r.has_survey) ? [
        row(`Індекс спроможності ${info('IDM')}`, recs.map(r => r.IDM), idxCellF, { num: true }, isNum(bench?.data.IDM) ? nf(bench.data.IDM) : null),
        row(`Стійкість і результати ${info('IRO')}`, recs.map(r => r.IRO), idxCellF, { num: true }, isNum(bench?.data.IRO) ? nf(bench.data.IRO) : null),
        row(`Рівень ${info('level')}`, recs.map(r => r.level_name), (v, k) => levelBadge(recs[k].level, v)),
      ] : []),
    ].join('');

    const indGroups = Object.entries(meta.subindices).map(([code, s]) => {
      const inds = meta.indicators.filter(i => i.subindex === code && recs.some(r => isNum(r.raw[i.code])));
      if (!inds.length) return '';
      return group(s.name, inds.map(i => row(`${esc(i.short_name || i.name)} ${info(i.code)} ${codeTag(i.code)}`, recs.map(r => r.norm[i.code]),
        (v, k) => `${isNum(v) ? `<div class="barcell">${bar(v)}<span class="v">${nf(v)}</span></div>` : ''}<div class="def">${valueOrWhy(recs[k], i.code, recs[k].raw[i.code])}</div>`,
        { num: true, better: i.direction === -1 ? -1 : 1 },
        bench && isNum(bench.data.norm?.[i.code]) ? `<div class="barcell">${bar(bench.data.norm[i.code])}<span class="v">${nf(bench.data.norm[i.code])}</span></div><div class="def">${fmtInd(i.code, bench.data.raw?.[i.code]) ?? ''}</div>` : null)).join(''));
    }).join('');

    const ctxRows = [
      row('Тип громади', recs.map(r => hType(r)), v => esc(v || '—')),
      row('Область', recs.map(r => r.oblast), v => esc(v || '—')),
      row(`Населення (2022) ${info('X_POP')}`, recs.map(r => r.context.X_POP), (v, k) => (isNum(v) ? `${fInt(v)}<div class="def">${esc(recs[k].context.X_SIZE || '')}</div>` : NA)),
      row(`Доходи на мешканця ${info('X_REV_PC')}`, recs.map(r => r.context.X_REV_PC), v => (isNum(v) ? `≈${fInt(v)} грн` : NA), { num: true }),
      row(`Статус території ${info('X_WAR')}`, recs.map(r => r.context.X_WAR), v => warBadge(v) || NA),
    ].join('');

    const hidden = meta.indicators.filter(i => !recs.some(r => isNum(r.raw[i.code]))).length;
    const showSame = state.cmpShowSame !== false;
    body = `
      <div class="cmp-tools">
        <div class="actions">
          <label class="field"><span class="small">Еталон</span><select id="cmp-bench">${benchOpts.map(([k, l]) => `<option value="${k}"${k === bk ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          <label class="check small"><input type="checkbox" id="cmp-diff" ${showSame ? '' : 'checked'}> Лише відмінності</label>
        </div>
        <div class="actions">
          <button type="button" class="btn" id="cmp-map">Відкрити на мапі</button>
          <button type="button" class="btn" id="cmp-copy">Скопіювати посилання</button>
          <button type="button" class="btn" id="cmp-csv">CSV</button>
          <button type="button" class="btn" id="cmp-xlsx">XLSX</button>
          <button type="button" class="btn" id="cmp-png">PNG</button>
        </div>
      </div>
      <div class="card"><h2>Скринінговий індекс і показники з відкритих даних</h2>
        <div class="legend" style="margin-bottom:8px">${recs.map((r, k) => `<span><i style="background:${HCOLORS[k]}"></i>${esc(r.hromada)}</span>`).join('')}
          ${bench ? `<span><i style="background:transparent;border-left:2px dashed var(--text);width:0;border-radius:0"></i>${esc(bench.label)}</span>` : ''}</div>
        ${compareChart(recs, bench, meta, colors)}
        <p class="xs muted">Усі значення — на шкалі 0–1 (більше — краще). Наведіть на смугу, щоб побачити фактичне значення.</p></div>
      <div class="table-wrap mt"><table class="cmp${showSame ? ' show-same' : ''}" id="cmp-table">${head}
        ${group('Індекси та місця', indexRows)}${indGroups}${group('Контекст громади', ctxRows)}</table></div>
      <p class="xs muted mt">Зелена смужка ліворуч — найкраще значення серед вибраних, червона — найгірше.
        ${hidden ? `Приховано ${hidden} ${plural(hidden, 'показник', 'показники', 'показників')} без даних у жодної з громад (переважно з анкети самооцінки).` : ''}</p>`;
  }

  const sim = recs[0]?.similar?.items?.filter(x => !ids.includes(x.katottg)).slice(0, 6) || [];
  const simChips = recs.length && recs.length < 4 && sim.length ? `<div class="chips"><span class="xs muted">Схожі на «${esc(recs[0].hromada)}» (${esc(recs[0].similar.type)}, ${esc(recs[0].similar.size)}):</span>
    ${sim.map(x => `<button type="button" class="chip" data-add="${esc(x.katottg)}">+ ${esc(x.hromada)}</button>`).join('')}</div>` : '';

  app.innerHTML = `<div class="section-title" style="margin-top:0"><h1>Порівняння громад</h1>${recs.length ? `<span class="small muted">${recs.length} ${plural(recs.length, 'громада', 'громади', 'громад')}</span>` : ''}</div>
    ${picker}${simChips}${recs.length ? body : presets}`;

  // вибір громади
  const exclude = new Set(ids);
  if (document.getElementById('cmp-combo')) combo(document.getElementById('cmp-combo'), list.items, exclude, r => go([...ids, r.katottg]));
  app.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => go([...ids, b.dataset.add])));
  app.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => go(ids.filter(x => x !== b.dataset.remove))));
  document.getElementById('cmp-clear')?.addEventListener('click', () => { state.compare = []; save('idm.compare', '[]'); go([]); });

  // готові добірки
  const withOD = list.items.filter(r => isNum(r.IDM_OD));
  const pick = {
    top: () => withOD.slice().sort((a, b) => b.IDM_OD - a.IDM_OD).slice(0, 4),
    big: () => list.items.filter(r => r.oblast === document.getElementById('ps-big').value && isNum(r.X_POP)).sort((a, b) => b.X_POP - a.X_POP).slice(0, 4),
    range: () => {
      const g = withOD.filter(r => r.oblast === document.getElementById('ps-range').value).sort((a, b) => b.IDM_OD - a.IDM_OD);
      if (g.length <= 4) return g;
      const m = Math.floor(g.length / 2);
      return [g[0], g[m - 1], g[m], g[g.length - 1]];
    },
    recent: () => recent.slice(0, 4).map(id => byId.get(id)),
  };
  app.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => go(pick[b.dataset.preset]().map(r => r.katottg))));
  if (document.getElementById('ps-sim')) {
    combo(document.getElementById('ps-sim'), list.items, new Set(), async r => {
      const p = await api(`/api/hromadas/${encodeURIComponent(r.katottg)}`);
      const near = (p.similar?.items || []).filter(x => isNum(x.IDM_OD) && isNum(p.IDM_OD))
        .sort((a, b) => Math.abs(a.IDM_OD - p.IDM_OD) - Math.abs(b.IDM_OD - p.IDM_OD)).slice(0, 3);
      go([r.katottg, ...near.map(x => x.katottg)]);
    }, 'Назва громади');
  }

  if (!recs.length) return;
  // інструменти
  document.getElementById('cmp-bench').addEventListener('change', e => { state.cmpBench = e.target.value; route(); });
  document.getElementById('cmp-diff').addEventListener('change', e => {
    state.cmpShowSame = !e.target.checked;
    document.getElementById('cmp-table').classList.toggle('show-same', state.cmpShowSame);
  });
  app.querySelectorAll('tr.grp-head button').forEach(b => b.addEventListener('click', () => {
    const tb = b.closest('tbody');
    b.setAttribute('aria-expanded', String(!tb.classList.toggle('collapsed')));
  }));
  const msg = document.getElementById('cmp-msg');
  document.getElementById('cmp-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); msg.textContent = 'Посилання скопійовано.'; } catch { msg.textContent = `Посилання: ${location.href}`; }
  });
  document.getElementById('cmp-map').addEventListener('click', () => { state.mapHighlight = ids.slice(); location.hash = '#/mapa'; });
  const tableData = () => {
    const header = ['Показник', ...recs.map(r => r.hromada)];
    const rows = [
      ['Код КАТОТТГ', ...recs.map(r => r.katottg)], ['Область', ...recs.map(r => r.oblast)], ['Тип', ...recs.map(r => hType(r))],
      ['Скринінговий індекс (IDM_OD)', ...recs.map(r => r.IDM_OD ?? '')], ['Місце в країні', ...recs.map(r => r.rank.IDM_OD ?? '')],
      ['Діапазон місць (90%)', ...recs.map(r => (r.sensitivity ? `${r.sensitivity.rank_p05}–${r.sensitivity.rank_p95}` : ''))],
      ['Медіана схожих громад', ...recs.map(r => r.similar?.median_IDM_OD ?? '')],
      ['Повнота даних (0–1)', ...recs.map(r => r.od_coverage ?? '')],
      ...meta.indicators.filter(i => recs.some(r => isNum(r.raw[i.code]))).flatMap(i => [
        [`${i.short_name || i.name} (${i.code})${i.unit === '%' ? ', %' : ''}`, ...recs.map(r => r.raw[i.code] ?? '')],
        [`${i.short_name || i.name} (${i.code}), 0–1`, ...recs.map(r => r.norm[i.code] ?? '')]]),
      ['Населення (2022)', ...recs.map(r => r.context.X_POP ?? '')], ['Доходи на мешканця, грн (наближено)', ...recs.map(r => r.context.X_REV_PC ?? '')],
      ['Статус території', ...recs.map(r => (isNum(r.context.X_WAR) ? WAR_LABELS[r.context.X_WAR] : ''))],
    ];
    return { header, rows };
  };
  const base = `porivniannia_${new Date().toISOString().slice(0, 10)}`;
  document.getElementById('cmp-csv').addEventListener('click', () => { const t = tableData(); downloadBlob(new Blob([csvText(t.header, t.rows)], { type: 'text/csv;charset=utf-8' }), `${base}.csv`); });
  document.getElementById('cmp-xlsx').addEventListener('click', async () => {
    const t = tableData();
    try {
      const res = await fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: base, sheet: 'Порівняння', ...t }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      downloadBlob(await res.blob(), `${base}.xlsx`);
    } catch (err) { msg.textContent = `Не вдалося сформувати XLSX: ${err.message}`; }
  });
  document.getElementById('cmp-png').addEventListener('click', () => {
    const svg = document.getElementById('cmp-svg'), vb = svg.viewBox.baseVal, scale = 2;
    const clone = svg.cloneNode(true);
    const cs2 = getComputedStyle(document.documentElement);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.insertAdjacentHTML('afterbegin', `<style>text{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:12px;fill:${cs2.getPropertyValue('--muted')}} .lbl{fill:${cs2.getPropertyValue('--text')};font-size:13px} .val{fill:${cs2.getPropertyValue('--text')};font-size:11px}</style>`);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = vb.width * scale; c.height = vb.height * scale;
      const ctx = c.getContext('2d'); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0, vb.width, vb.height);
      c.toBlob(b => downloadBlob(b, `${base}.png`), 'image/png');
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
  });
}

// ------------------------------------------------------------------ якість даних і службові дії

const hLink = h => `<a href="#/h/${encodeURIComponent(h.katottg)}">${esc(h.hromada)}</a> <span class="xs muted">${esc(h.oblast)}</span>`;
function hList(rows, extra = () => '') {
  if (!rows.length) return '<p class="small muted">Немає.</p>';
  return `<ul class="sw-list small" style="max-height:260px;overflow:auto">${rows.map(h => `<li>${hLink(h)}${extra(h)}</li>`).join('')}</ul>`;
}
const MATCH = { auto: 'знайдено автоматично', manual: 'вказано вручну', none: 'не знайдено', ambiguous: 'неоднозначно', 'немає': 'не перевірялося' };
const countRows = counts => Object.entries(counts).sort((a, b) => b[1] - a[1])
  .map(([k, n]) => `<div class="kv-row"><dt>${esc(MATCH[k] || k)}</dt><dd>${fInt(n)}</dd></div>`).join('');

async function renderQuality() {
  setNav('yakist');
  const [meta, list, q] = await Promise.all([getMeta(), getList(), api('/api/quality')]);
  const pz = q.prozorro, c = pz.coverage;
  const ok = counts => (counts.auto ?? 0) + (counts.manual ?? 0);
  const pct = (n, d) => (d ? ` <span class="muted">(${fPct(n / d)})</span>` : '');
  app.innerHTML = `
    <div class="section-title" style="margin-top:0"><h1>Якість даних</h1>
      <span class="small muted">${meta.data.updated ? `дані станом на ${new Date(meta.data.updated).toLocaleString('uk-UA', { dateStyle: 'long', timeStyle: 'short' })}` : ''}</span></div>
    <p class="intro muted small">Що зіставлено з реєстрами, чого бракує і які значення варто перевірити вручну. Сторінка для дослідника й рецензентів.</p>
    ${pz.provisional ? `<div class="notice warn small"><span class="badge prov">попередні дані</span> Завантаження документів Prozorro ще триває: на момент останнього перерахунку в середньому було ${fPct(c.median)} закупівель громади. Частка ІТ (O3) і конкурентні закупівлі (C4) — оцінки за випадковою вибіркою.</div>` : ''}
    <div class="grid kpis mt">
      <div class="card kpi"><div class="label">Громад у переліку</div><div class="value">${fInt(q.total)}</div><div class="sub">анкет самооцінки: ${fInt(q.surveys)}</div></div>
      <div class="card kpi"><div class="label">Зіставлено з data.gov.ua</div><div class="value">${fInt(ok(q.datagov.counts))}</div><div class="sub">не знайдено ${q.datagov.none.length}, неоднозначно ${q.datagov.ambiguous.length}</div></div>
      <div class="card kpi"><div class="label">Зіставлено з Prozorro</div><div class="value">${fInt(ok(pz.counts))}</div><div class="sub">не знайдено ${pz.none.length}, неоднозначно ${pz.ambiguous.length}</div></div>
      <div class="card kpi"><div class="label">Вибірка Prozorro ${info('prozorro_coverage')}</div><div class="value">${c ? fPct(c.median) : '—'}</div><div class="sub">${c ? `медіана; ≥20% — у ${fInt(c.ge20)}, повністю — у ${fInt(c.full)}` : 'немає даних'}</div></div>
    </div>
    <div class="grid two mt">
      <div class="card"><h2>data.gov.ua: зіставлення рад</h2><dl class="kv small">${countRows(q.datagov.counts)}</dl>
        <h3 class="mt">Раду не знайдено (${q.datagov.none.length})</h3>
        <p class="xs muted">Для цих громад відкриті дані (C1, C6) рахуються як 0: ради немає на національному порталі.</p>${hList(q.datagov.none)}
        <h3 class="mt">Неоднозначно — потрібне ручне зіставлення (${q.datagov.ambiguous.length})</h3>${hList(q.datagov.ambiguous)}
        <p class="xs muted">Виправлення: впишіть ідентифікатори організацій у стовпець <code>datagov_org</code> файлу <code>crosswalk.csv</code>.</p></div>
      <div class="card"><h2>Prozorro: замовники та покриття</h2><dl class="kv small">${countRows(pz.counts)}</dl>
        ${c ? `<dl class="kv small mt"><div><dt>Покриття: мінімум / 10-й перцентиль</dt><dd>${fPct(c.min)} / ${fPct(c.p10)}</dd></div>
          <div><dt>Медіана / 90-й перцентиль / максимум</dt><dd>${fPct(c.median)} / ${fPct(c.p90)} / ${fPct(c.max)}</dd></div>
          <div><dt>Громад з покриттям ≥ 20%</dt><dd>${fInt(c.ge20)}${pct(c.ge20, c.n)}</dd></div><div><dt>Повністю завантажено</dt><dd>${fInt(c.full)}${pct(c.full, c.n)}</dd></div></dl>` : ''}
        <h3 class="mt">Замовника не знайдено (${pz.none.length})</h3>${hList(pz.none)}
        <h3 class="mt">Неоднозначно (${pz.ambiguous.length})</h3>${hList(pz.ambiguous)}
        <h3 class="mt">Зіставлено, але немає завершених закупівель (${pz.no_tenders.length})</h3>${hList(pz.no_tenders, h => (isNum(h.n_index) ? ` <span class="xs muted">· закупівель у реєстрі: ${h.n_index}</span>` : ''))}
        <p class="xs muted">Виправлення: впишіть коди ЄДРПОУ розпорядників у стовпець <code>edrpou</code> файлу <code>crosswalk.csv</code>.</p></div>
    </div>
    <div class="section-title"><h2>Відсутні поля</h2></div>
    <div class="table-wrap"><table><thead><tr><th>Поле</th><th class="num">Немає у громад</th><th style="width:40%">Частка</th></tr></thead><tbody>
      ${q.missing.map(m => `<tr><td>${esc(m.label)} <span class="code">${esc(m.key)}</span></td><td class="num">${fInt(m.missing)}</td>
        <td><div class="barcell"><div class="bar"><i style="width:${(m.missing / q.total) * 100}%;background:${m.missing / q.total > 0.5 ? 'var(--bad)' : m.missing ? 'var(--warn)' : 'var(--good)'}"></i></div><span class="v">${fPct(m.missing / q.total)}</span></div></td></tr>`).join('')}
    </tbody></table></div>
    <div class="section-title"><h2>Аномалії для ручної перевірки</h2></div>
    <div class="grid two">
      <div class="card"><h3>Частка ІТ у закупівлях понад 50% (${q.anomalies.o3_high.length})</h3>
        <p class="xs muted">Здебільшого громади з дуже малою кількістю закупівель у вибірці: одна велика ІТ-закупівля дає 100%. «Мала вибірка» — менше 30 завершених закупівель.</p>
        <div class="table-wrap"><table><thead><tr><th>Громада</th><th>Статус</th><th class="num">O3</th><th class="num">Закупівель</th><th class="num">Вибірка</th></tr></thead><tbody>
        ${q.anomalies.o3_high.map(h => `<tr><td>${hLink(h)}${h.small_sample ? ' <span class="badge prov">мала вибірка</span>' : ''}</td><td>${warBadge(h.X_WAR) || '—'}</td><td class="num">${fRaw(h.O3)}%</td><td class="num">${isNum(h.n) ? h.n : '—'}</td><td class="num">${isNum(h.coverage) ? fPct(h.coverage) : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Немає.</td></tr>'}
        </tbody></table></div></div>
      <div class="card"><h3>Конкурентні закупівлі = 0 при ≥500 закупівлях (${q.anomalies.c4_zero.length})</h3>
        <p class="xs muted">Велика громада без жодної конкурентної процедури у вибірці — імовірно, у вибірку потрапили лише звіти про закупівлі; перевірити після повного завантаження.</p>
        <div class="table-wrap"><table><thead><tr><th>Громада</th><th>Статус</th><th class="num">У реєстрі</th><th class="num">У вибірці</th><th class="num">Вибірка</th></tr></thead><tbody>
        ${q.anomalies.c4_zero.map(h => `<tr><td>${hLink(h)}</td><td>${warBadge(h.X_WAR) || '—'}</td><td class="num">${fInt(h.n_index)}</td><td class="num">${isNum(h.n) ? h.n : '—'}</td><td class="num">${isNum(h.coverage) ? fPct(h.coverage) : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Немає.</td></tr>'}
        </tbody></table></div></div>
    </div>`;
  state.scrollAfter = null;
}

// ------------------------------------------------------------------ методика і словник

// ------------------------------------------------------------------ словник метрик
const GL_UNITS = { IDM_OD: 'шкала 0–1', IDM: 'шкала 0–1', IRO: 'шкала 0–1', level: '4 рівні', typology: 'типи A–D', od_coverage: '%',
  prozorro_coverage: '%', stability: '3 категорії', X_POP: 'осіб', X_SIZE: '6 груп', X_REV_PC: 'грн на мешканця', X_WAR: '4 категорії', X_TYPE: '3 типи' };
const GL_TAGS = { index: ['в індексі', 'tag-index'], context: ['контекст', 'tag-ctx'], survey: ['після анкети', 'tag-survey'], service: ['службовий', 'tag-svc'] };

/** Групи словника: які записи показувати і з яким ярликом. */
function glossaryGroups(meta, hasSurveys) {
  const od = meta.indicators.filter(i => i.source === 'OD');
  const g = codes => codes.filter(c => meta.glossary?.[c] || od.some(i => i.code === c));
  return [
    { id: 'indexes', name: 'Індекси', intro: 'Підсумкові оцінки громади. Скринінговий індекс рахується для всіх громад уже зараз, решта — після анкети самооцінки.',
      items: g(['IDM_OD', 'IDM', 'IRO', 'level', 'typology']).map(c => [c, c === 'IDM_OD' || hasSurveys ? (c === 'IDM_OD' ? 'index' : 'service') : 'survey']) },
    { id: 'inds', name: 'Показники індексу', intro: 'П’ять показників з відкритих реєстрів, із яких складається скринінговий індекс. Кожен переводиться на шкалу 0–1.',
      items: od.filter(i => i.index !== false).map(i => [i.code, 'index']) },
    { id: 'ctx', name: 'Контекст', intro: 'Допомагають чесно порівнювати громади, але до індексу не входять.',
      items: [...od.filter(i => i.index === false).map(i => i.code), ...g(['X_POP', 'X_SIZE', 'X_REV_PC', 'X_WAR', 'X_TYPE'])].map(c => [c, 'context']) },
    { id: 'svc', name: 'Службові', intro: 'Показують, наскільки можна довіряти значенню й місцю громади.',
      items: g(['od_coverage', 'prozorro_coverage', 'stability']).map(c => [c, 'service']) },
  ].filter(x => x.items.length);
}

function glossaryCard(meta, code, tag) {
  const t = term(code), i = t.ind;
  const [tagName, tagCls] = GL_TAGS[tag];
  const unit = i?.unit || GL_UNITS[code];
  const src = i ? SRC[i.source] : null;
  const host = t.source_url ? (() => { try { return new URL(t.source_url).host; } catch { return t.source_url; } })() : '';
  const tech = i ? [
    i.name !== (i.short_name || i.name) ? ['Повна назва', esc(i.name)] : null,
    Array.isArray(i.goalposts) ? ['Межі шкали', esc(i.goalposts.map(v => (v === 'p90' ? '90-й перцентиль' : v)).join(' … ')) + (i.transform === 'log1p' ? ' (логарифмічна шкала)' : '')] : null,
    ['Напрям', i.direction === -1 ? 'менше — краще' : 'більше — краще'],
    isNum(i.weight) ? ['Вага', i.index === false ? '0 (не входить до індексу)' : nf(i.weight, 2)] : null,
    i.source_detail ? ['Деталі джерела', esc(i.source_detail)] : null,
  ].filter(Boolean) : [];
  const search = [code, t.name, t.full, t.plain, t.how, t.why].filter(Boolean).join(' ').toLowerCase();
  return `<article class="gl-card" id="g-${esc(code)}" data-search="${esc(search)}">
    <header><h3>${esc(t.name)}</h3>${/^[A-Z]/.test(code) ? `<span class="code">${esc(code)}</span>` : ''}${unit ? `<span class="gl-unit">${esc(unit)}</span>` : ''}<span class="gl-tag ${tagCls}">${tagName}</span></header>
    ${t.plain ? `<p class="gl-plain">${esc(t.plain)}</p>` : ''}
    <dl class="gl-dl">
      ${t.why ? `<div><dt>Чому важливо</dt><dd>${esc(t.why)}</dd></div>` : ''}
      ${t.how && t.how !== t.plain ? `<div><dt>Як рахується</dt><dd>${esc(t.how)}</dd></div>` : ''}
      ${src ? `<div><dt>Джерело</dt><dd>${esc(src.name)}${host ? ` · <a href="${esc(t.source_url)}" target="_blank" rel="noopener">${esc(host)}</a>` : ''}</dd></div>` : ''}
    </dl>
    ${tech.length ? `<details class="gl-tech"><summary>Технічні деталі</summary><dl class="kv">${tech.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></details>` : ''}
  </article>`;
}

function glossaryHtml(meta, hasSurveys) {
  const groups = glossaryGroups(meta, hasSurveys);
  const total = groups.reduce((s, x) => s + x.items.length, 0);
  return `<section class="glossary" id="slovnyk">
    <div class="section-title"><h2>Словник метрик</h2><span class="small muted">${total} записів</span></div>
    <div class="gl-bar">
      <input type="search" id="gl-q" placeholder="Пошук: назва, код або слово" aria-label="Пошук у словнику">
      <div class="gl-chips" role="group" aria-label="Розділи словника">
        <button type="button" class="chip" aria-pressed="true" data-gl="all">Усі <span>${total}</span></button>
        ${groups.map(x => `<button type="button" class="chip" aria-pressed="false" data-gl="${x.id}">${esc(x.name)} <span>${x.items.length}</span></button>`).join('')}
      </div>
    </div>
    ${groups.map(x => `<div class="gl-group" data-group="${x.id}">
      <div class="gl-head"><h3>${esc(x.name)}</h3><p class="small muted">${esc(x.intro)}</p></div>
      <div class="gl-grid">${x.items.map(([c, tag]) => glossaryCard(meta, c, tag)).join('')}</div></div>`).join('')}
    <p class="gl-empty muted" hidden>Нічого не знайдено. Спробуйте інше слово або код показника.</p>
  </section>`;
}

function bindGlossary() {
  const root = document.getElementById('slovnyk');
  if (!root) return;
  const q = root.querySelector('#gl-q');
  let group = 'all';
  const apply = () => {
    const s = q.value.trim().toLowerCase();
    let shown = 0;
    root.querySelectorAll('.gl-group').forEach(g => {
      let n = 0;
      g.querySelectorAll('.gl-card').forEach(c => {
        const ok = (group === 'all' || g.dataset.group === group) && (!s || c.dataset.search.includes(s));
        c.hidden = !ok; n += ok;
      });
      g.hidden = !n; shown += n;
    });
    root.querySelector('.gl-empty').hidden = shown > 0;
  };
  q.addEventListener('input', apply);
  root.querySelectorAll('[data-gl]').forEach(b => b.addEventListener('click', () => {
    group = b.dataset.gl;
    root.querySelectorAll('[data-gl]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    apply();
  }));
}

async function renderMethod() {
  setNav('metodyka');
  const [meta, list, q, v] = await Promise.all([getMeta(), getList(), api('/api/quality').catch(() => null), api('/api/validation').catch(() => null)]);
  const sens = list.sensitivity;
  const cov = q?.prozorro?.coverage;
  const warLoaded = list.items.some(r => isNum(r.X_WAR));
  const limits = [
    cov && q.prozorro.provisional ? `<b>Prozorro — попередні дані.</b> Документи закупівель ще завантажуються: медіанне покриття ${fPct(cov.median)}, повністю — ${fInt(cov.full)} громад. O3 і C4 до завершення — оцінки за випадковою вибіркою закупівель.` : '<b>Prozorro.</b> Враховано закупівлі розпорядників громади (рада, виконком, управління), без комунальних підприємств і закладів.',
    q ? `<b>Зіставлення з data.gov.ua за назвою ради.</b> Не знайдено на порталі ${fInt(q.datagov.none.length)} рад (для них C1 і C6 = 0), неоднозначно ${fInt(q.datagov.ambiguous.length)} (значення порожні). Помилки зіставлення можливі для перейменованих громад.` : '',
    q ? `<b>Зіставлення замовників Prozorro.</b> Не знайдено ${fInt(q.prozorro.none.length)}, неоднозначно ${fInt(q.prozorro.ambiguous.length)} громад.` : '',
    `<b>Правило покриття.</b> Скринінговий індекс рахується лише за наявності щонайменше 3 з 5 показників; ${fInt(list.items.filter(r => r.od_insufficient).length)} громад мають «недостатньо даних». Видатки на інформатизацію (O6) — лише контекст: ненульові видатки за програмами 7520/7530 є приблизно в 7% громад, решта фінансує ІТ через інші програми.`,
    '<b>Київ, АР Крим і Севастополь</b> не входять до переліку громад (місто Київ має особливий статус, Крим — тимчасово окупований і не реформований).',
    '<b>Окуповані та прифронтові громади</b> мають дуже мало закупівель і наборів даних; частки (O3, C4) там нестабільні, а низький індекс відображає умови війни, а не лише управлінські рішення.',
    list.hasSurveys ? '' : '<b>Анкет самооцінки ще немає.</b> Індекс спроможності IDM_TG, стійкість IRO, рівні та типи A–D поки не розраховані; скринінговий індекс охоплює лише 6 з 24 показників.',
    q && q.missing.find(m => m.key === 'X_POP')?.missing ? `<b>Немає даних про населення</b> для ${fInt(q.missing.find(m => m.key === 'X_POP').missing)} громад.` : '',
    '<b>Населення — довоєнна оцінка Держстату на 01.01.2022.</b> Через переміщення людей фактична чисельність може суттєво відрізнятися; доходи на мешканця (доходи за рік даних / населення 2022) — наближена величина.',
    '<b>Індекс Мінцифри не підключено:</b> Мінцифри не публікує результати свого Індексу цифрової трансформації за громадами, тому порівняння з ним (конвергентна валідність) ще не виконано. Якщо отримаєте таблицю (наприклад, від Мінцифри чи ОВА), її можна додати з файлу — показник з’явиться в профілях і «Валідації» автоматично.',
    warLoaded ? `<b>Статус території</b> — ${q?.war ? esc(q.war.source) : 'Перелік територій бойових дій та ТОТ'}. Зміни до Переліку, внесені після дати редакції, можуть бути не враховані; для громади береться найвищий чинний статус серед її населених пунктів (навіть якщо окупована лише частина).` : '<b>Статус території (бойові дії, окупація) не підключено</b> — окуповані й прифронтові громади поки не відокремлено в порівняннях.',
    sens ? `<b>Чутливість до ваг.</b> Місця громад суттєво залежать від ваг показників: стабільних — ${fInt(sens.stable)} з ${fInt(sens.hromadas)}; багато громад мають однакові значення (особливо 0), тому рейтинг краще читати групами, а не окремими місцями.` : '',
  ].filter(Boolean);
  const gp = i => (Array.isArray(i.goalposts) ? i.goalposts.map(v => (v === 'p90' ? '90-й перцентиль' : v)).join(' … ') : '');
  const dict = glossaryHtml(meta, list.hasSurveys);
  const sections = Object.entries(meta.subindices).map(([code, s]) => `
    <div class="section-title"><h2>${esc(s.name)} <span class="code">${esc(code)}</span></h2>
      <span class="small muted">входить до: ${esc(tName(s.index === 'IRO' ? 'IRO' : 'IDM'))}</span></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Показник</th><th>Що показує і як рахується</th><th>Джерело</th><th>Межі шкали</th><th>Напрям</th></tr></thead>
      <tbody>${meta.indicators.filter(i => i.subindex === code).map(i => `
        <tr><td><div class="ind-name">${esc(i.short_name || i.name)} ${codeTag(i.code)}</div><div class="def">${esc(i.name)}</div></td>
          <td class="small">${esc(i.plain)}<div class="def"><b>Як рахується:</b> ${esc(i.definition)}</div>${i.why ? `<div class="def"><b>Чому важливо:</b> ${esc(i.why)}</div>` : ''}</td>
          <td class="small">${srcBadge(i.source)}${i.source_detail ? `<div class="def">${esc(i.source_detail)}</div>` : ''}${i.source_url ? `<div class="def"><a href="${esc(i.source_url)}" target="_blank" rel="noopener">${esc(new URL(i.source_url).host)}</a></div>` : ''}</td>
          <td class="small">${esc(gp(i))}${i.transform === 'log1p' ? ' (лог. шкала)' : ''}</td>
          <td class="small">${i.direction === -1 ? 'менше — краще' : 'більше — краще'}</td></tr>`).join('')}
      </tbody></table></div>`).join('');
  const w = meta.model.subindex_weights || {};
  app.innerHTML = `
    <h1>Методика</h1>
    <p class="intro muted">Тут пояснено всі індекси та показники платформи простими словами. Кнопка ${info('IDM_OD')} поруч із назвою будь-якого показника на інших сторінках показує те саме пояснення.</p>
    ${dict}
    <div class="card mt stack small">
      <p><b>Агрегування.</b> Індекс спроможності поєднує три виміри ${meta.model.aggregation === 'geometric' ? 'зваженим геометричним середнім: слабкий вимір не компенсується сильними' : 'зваженим арифметичним середнім'}.
        Ваги: ${Object.entries(w).map(([k, v]) => `${esc(meta.subindices[k]?.name || k)} — ${nf(v, 2)}`).join('; ')}.</p>
      <p><b>Нормування.</b> Кожен показник переводиться на шкалу 0–1 методом «відстань до цілі»: (x − min) / (max − min) з обрізанням до 0–1. Вимір рахується, якщо дані є щонайменше для ${Math.round((meta.model.min_coverage || 0) * 100)}% його ваги.</p>
      <p class="muted">Відсутні значення показуються як «немає даних» з причиною і ніколи не замінюються нулем. Склад показників, межі та ваги задано у <code>config/indicators.yaml</code> і <code>config/model.yaml</code>.</p>
    </div>
    <div class="section-title"><h2>Чутливість місць до ваг ${info('stability')}</h2></div>
    <div class="card small stack">
      <p>Щоб перевірити, наскільки рейтинг залежить від методичних рішень, скринінговий індекс перераховано ${sens ? fInt(sens.runs) : 500} разів: ваги п’яти показників випадково змінювалися навколо рівних (розподіл Діріхле), а усереднення чергувалося між арифметичним і геометричним. Для кожної громади показано 90% інтервал місця.</p>
      ${sens ? `<dl class="kv"><div><dt>Середня кореляція рангів Спірмена з базовим рейтингом</dt><dd>${nf(sens.mean_spearman_vs_base)} (мінімум ${nf(sens.min_spearman_vs_base)})</dd></div>
        <div><dt>Стабільні / помірно стабільні / нестабільні місця</dt><dd>${fInt(sens.stable)} / ${fInt(sens.moderate)} / ${fInt(sens.unstable)}</dd></div>
        <div><dt>Медіанна ширина інтервалу</dt><dd>${fPct(sens.median_width)} від кількості громад</dd></div></dl>` : ''}
      <p class="muted">Розрахунок оновлюється автоматично щоразу, коли змінюються файли даних (зокрема після остаточного завантаження Prozorro). Інтервал місця є в профілі громади, у стовпцях переліку «Діапазон місць» і «Стабільність місця» та в експорті.</p>
    </div>
    ${v ? `<div class="section-title"><h2>Валідація</h2></div>
    <div class="grid two">
      <div class="card small stack">
        <p>Чи пов'язаний скринінговий індекс із ресурсами громади? Кореляція рангів Спірмена (ρ) з контекстними змінними, які <b>не входять</b> до індексу:</p>
        <dl class="kv">
          <div><dt>Населення (2022) ${info('X_POP')}</dt><dd>${v.spearman.X_POP ? `ρ = ${nf(v.spearman.X_POP.rho)} <span class="xs muted">n = ${fInt(v.spearman.X_POP.n)}</span>` : 'немає даних'}</dd></div>
          <div><dt>Доходи на мешканця ${info('X_REV_PC')}</dt><dd>${v.spearman.X_REV_PC ? `ρ = ${nf(v.spearman.X_REV_PC.rho)} <span class="xs muted">n = ${fInt(v.spearman.X_REV_PC.n)}</span>` : 'немає даних'}</dd></div>
          ${v.spearman.X_MDT ? `<div><dt>Індекс Мінцифри</dt><dd>ρ = ${nf(v.spearman.X_MDT.rho)}</dd></div>` : ''}
        </dl>
        <p class="muted">Слабкий додатний зв'язок означає, що більші й заможніші громади в середньому трохи вищі в рейтингу, але індекс не зводиться до розміру чи багатства.</p>
        <h3>Медіана індексу за розміром громади</h3>
        ${(() => { const mx = Math.max(...v.by_size.map(b => b.median || 0), 0.01); return v.by_size.map(b => `<div class="sub-row"><div>${esc(b.label)} <span class="xs muted">(${b.n})</span></div>${bar(b.median / mx * 0.8)}<div class="val">${isNum(b.median) ? nf(b.median) : '—'}</div></div>`).join(''); })()}
      </div>
      <div class="card small stack">
        <p><b>Просторова автокореляція (I Морана).</b> Чи схожі значення індексу в сусідніх громадах? Сусіди — громади зі спільною межею (за межами OCHA/HDX), ваги нормовані по рядку, значущість — перестановочним тестом.</p>
        ${v.moran ? `<dl class="kv"><div><dt>I Морана</dt><dd>${nf(v.moran.I, 3)}</dd></div><div><dt>Очікуване за випадковості</dt><dd>${nf(v.moran.expected, 4)}</dd></div>
          <div><dt>p (${fInt(v.moran.permutations)} перестановок)</dt><dd>${v.moran.p_value <= 0.001 ? '≤ 0,001' : nf(v.moran.p_value, 3)}</dd></div><div><dt>Громад</dt><dd>${fInt(v.moran.n)}</dd></div></dl>
          <p class="muted">${v.moran.p_value < 0.05 ? (v.moran.I > 0.3 ? 'Сильна' : v.moran.I > 0.1 ? 'Помірна' : 'Слабка, але статистично значуща') + ' додатна автокореляція: громади з високим і низьким індексом утворюють просторові скупчення (див. «Мапу»).' : 'Статистично значущої просторової автокореляції немає.'}</p>` : '<p class="muted">Файл сусідства громад не знайдено (створюється командою idm-tg map).</p>'}
      </div>
    </div>` : ''}
    <div class="section-title"><h2>Рівні зрілості ${info('level')}</h2></div>
    <div class="table-wrap"><table><thead><tr><th>Рівень</th><th class="num">Індекс спроможності від</th><th class="num">Найслабший вимір від</th></tr></thead>
      <tbody>${(meta.levels || []).map(l => `<tr><td>${levelBadge(l.level, l.name)}</td><td class="num">${nf(l.min_index)}</td><td class="num">${nf(l.min_subindex)}</td></tr>`).join('')}</tbody></table></div>
    ${sections}
    <div class="section-title"><h2>Обмеження</h2></div>
    <div class="card small"><ul class="sw-list">${limits.map(l => `<li>${l}</li>`).join('')}</ul></div>
    <div class="section-title"><h2>Кодова книга</h2>
      <div class="actions"><a class="btn" href="/api/codebook?format=csv" download>Завантажити CSV</a><a class="btn" href="/api/codebook?format=xlsx" download>Завантажити XLSX</a></div></div>
    <p class="small muted">Опис кожного стовпця експорту та знімка даних: назва, що показує, одиниця, джерело і формула. Генерується з <code>config/indicators.yaml</code>, тож завжди відповідає поточній методиці; входить також до експорту XLSX і до кожного знімка даних.</p>
    <div class="section-title"><h2>Джерела даних</h2></div>
    <div class="card small stack">
      <p><b>Prozorro</b> — <a href="https://prozorro.gov.ua/" target="_blank" rel="noopener">prozorro.gov.ua</a>, публічний API закупівель (частка ІТ і конкурентних закупівель).</p>
      <p><b>data.gov.ua</b> — <a href="https://data.gov.ua/" target="_blank" rel="noopener">Єдиний державний вебпортал відкритих даних</a> (відкриті дані громад).</p>
      <p><b>OpenBudget</b> — <a href="https://openbudget.gov.ua/" target="_blank" rel="noopener">openbudget.gov.ua</a> (доходи бюджетів громад).</p>
      ${q?.war ? `<p><b>Статус території</b> — ${esc(q.war.source)} (<a href="https://zakon.rada.gov.ua/laws/show/z0380-25" target="_blank" rel="noopener">zakon.rada.gov.ua</a>).</p>` : ''}
      <p><b>Населення громад</b> — Держстат, «Чисельність наявного населення (за оцінкою) по регіонах, районах, територіальних громадах та населених пунктах» на 01.01.2022, <a href="https://data.gov.ua/dataset/cae08549-20f4-403d-9ce0-dd306ed9095c" target="_blank" rel="noopener">data.gov.ua</a>.</p>
      <p><b>Межі громад на мапі</b> — <a href="https://data.humdata.org/dataset/cod-ab-ukr" target="_blank" rel="noopener">OCHA/HDX: Ukraine — Subnational Administrative Boundaries (cod-ab-ukr)</a>, дані ДНВП «Картографія», стан на 01.09.2025; ліцензія <a href="https://creativecommons.org/licenses/by/3.0/igo/" target="_blank" rel="noopener">CC BY-IGO</a>. Межі спрощено для мапи; громади зіставлено за кодом КАТОТТГ.</p>
    </div>
    <div class="section-title"><h2>Контекстні змінні</h2><span class="muted small">не входять до індексу</span></div>
    <div class="table-wrap"><table><thead><tr><th>Змінна</th><th>Опис</th></tr></thead>
      <tbody>${(meta.context || []).filter(c => c.code !== 'X_MDT' || v?.spearman?.X_MDT).map(c => `<tr><td><span class="code">${esc(c.code)}</span></td><td>${esc(c.name)}</td></tr>`).join('')}</tbody></table></div>`;
  bindGlossary();
  const target = state.scrollAfter && document.getElementById(state.scrollAfter);
  if (target) {
    if (state.scrollAfter === 'slovnyk') setNav('slovnyk');
    target.scrollIntoView();
    if (target.classList.contains('gl-card')) { target.classList.add('flash'); setTimeout(() => target.classList.remove('flash'), 1800); }
  }
  state.scrollAfter = null;
}

// ------------------------------------------------------------------ маршрутизація

async function route() {
  hidePop();
  const hash = location.hash.replace(/^#/, '') || '/';
  const [, page, arg] = hash.split('/');
  try {
    if (!page) await renderOverview();
    else if (page === 'hromady') await renderList();
    else if (page === 'h' && arg) await renderProfile(decodeURIComponent(arg));
    else if (page === 'mapa') await renderMapPage();
    else if (page === 'yakist') await renderQuality();
    else if (page === 'porivniannia') await renderCompare(arg);
    else if (page === 'metodyka') await renderMethod();
    else { location.hash = '#/'; return; }
  } catch (e) {
    app.innerHTML = `<div class="card empty"><h2>Не вдалося завантажити дані</h2><p class="muted">${esc(e.message)}</p>
      <p class="muted small">Перевірте, що програма <code>npm start</code> ще працює в Терміналі.</p></div>`;
  }
}

document.addEventListener('click', e => { const t = e.target.closest?.('[data-scroll]'); if (t) document.getElementById(t.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }); });
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
route();
