// Мапа громад: inline-SVG без зовнішніх бібліотек. Межі — web/data/hromadas_map.json (команда `idm-tg map`).
// Картограма за вибраним показником (5 класів за квантилями, послідовна палітра), штрихування — «немає даних»,
// масштабування колесом, кнопками й подвійним клацанням, перетягування, підказка при наведенні.

const SVGNS = 'http://www.w3.org/2000/svg';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = v => typeof v === 'number' && Number.isFinite(v);
let geoPromise = null;
/** Колір категорії: власний (наприклад, статус території) або крок послідовної шкали. */
const catColor = (cats, k) => cats[k].color || `var(--seq${Math.min(5, 1 + Math.round(k * 4 / Math.max(1, cats.length - 1)))})`;
let uid = 0;

/** Межі громад (завантажуються один раз). */
export function loadGeo() {
  if (!geoPromise) {
    geoPromise = fetch('data/hromadas_map.json').then(r => {
      if (!r.ok) throw new Error('Файл меж громад не знайдено (web/data/hromadas_map.json). Створіть його командою idm-tg map.');
      return r.json();
    });
    geoPromise.catch(() => { geoPromise = null; });
  }
  return geoPromise;
}

/** Класи для картограми: межі 5 квантильних класів або явні категорії. */
export function classify(values, { categories } = {}) {
  if (categories) return { breaks: null, categories, cls: v => (isNum(v) ? categories.findIndex(c => c.test(v)) : -1) };
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return { breaks: [], cls: () => -1 };
  const q = p => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  const breaks = [...new Set([0.2, 0.4, 0.6, 0.8].map(q))];
  return { breaks, min: v[0], max: v[v.length - 1], cls: x => (isNum(x) ? breaks.filter(b => x >= b).length : -1) };
}

/**
 * Створює мапу в контейнері. opts:
 *   items      — громади (зведення з /api/hromadas);
 *   value      — r => число для картограми; format — v => текст значення;
 *   categories — [{ label, test }] для категорійних показників;
 *   highlight  — КАТОТТГ громади, яку виділити; oblast — область, до якої наблизити;
 *   interactive (true) — масштабування та перетягування; onClick(katottg).
 * Повертає { setMetric, focusHromada, focusOblast, reset }.
 */
export async function createMap(el, opts) {
  const geo = await loadGeo();
  const id = `m${++uid}`;
  const byId = new Map(opts.items.map(r => [r.katottg, r]));
  const W = geo.width, H = geo.height;
  let view = { x: 0, y: 0, w: W, h: H };

  el.classList.add('map');
  el.innerHTML = `
    <div class="map-stage">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || 'Мапа громад')}" tabindex="${opts.interactive === false ? -1 : 0}">
        <defs><pattern id="${id}-na" patternUnits="userSpaceOnUse" width="10" height="10" patternTransform="rotate(45)">
          <rect width="10" height="10" fill="var(--surface)"/><line x1="0" y1="0" x2="0" y2="10" stroke="var(--muted)" stroke-width="3" opacity=".45"/></pattern></defs>
        <g class="bg">${geo.oblasts.map(o => `<path d="${o.d}"/>`).join('')}</g>
        <g class="hr">${geo.hromadas.map(h => `<path data-k="${esc(h.k)}" d="${h.d}"/>`).join('')}</g>
        <g class="ob">${geo.oblasts.map(o => `<path data-o="${esc(o.n)}" d="${o.d}"/>`).join('')}</g>
        <g class="hl"></g>
      </svg>
      ${opts.interactive === false ? '' : `<div class="map-zoom" role="group" aria-label="Масштаб">
        <button type="button" class="btn" data-z="in" aria-label="Наблизити">+</button>
        <button type="button" class="btn" data-z="out" aria-label="Віддалити">−</button>
        <button type="button" class="btn" data-z="reset" aria-label="Уся країна">⤢</button></div>`}
      <div class="map-tip" hidden></div>
    </div>
    <div class="map-legend" aria-live="polite"></div>`;
  const svg = el.querySelector('svg'), tip = el.querySelector('.map-tip'), legend = el.querySelector('.map-legend');
  const hrPaths = new Map([...el.querySelectorAll('.hr path')].map(p => [p.dataset.k, p]));
  const obPaths = new Map([...el.querySelectorAll('.ob path')].map(p => [p.dataset.o, p]));
  const inList = new Set(opts.items.map(r => r.oblast));
  for (const [n, p] of obPaths) if (!inList.has(n)) p.classList.add('outside'); // Крим, Київ, Севастополь — поза переліком громад

  const pattern = el.querySelector('pattern');
  const apply = () => {
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    // штрихування однакової густоти за будь-якого масштабу
    const k = view.w / W;
    pattern.setAttribute('patternTransform', `rotate(45) scale(${k})`);
  };
  const clampView = () => {
    view.w = Math.min(W, Math.max(W / 60, view.w));
    view.h = view.w * H / W;
    view.x = Math.min(W - view.w * 0.2, Math.max(-view.w * 0.8, view.x));
    view.y = Math.min(H - view.h * 0.2, Math.max(-view.h * 0.8, view.y));
  };
  const toMap = (cx, cy) => {
    const r = svg.getBoundingClientRect();
    const s = Math.max(view.w / r.width, view.h / r.height); // preserveAspectRatio: xMidYMid meet
    const ox = (r.width - view.w / s) / 2, oy = (r.height - view.h / s) / 2;
    return [view.x + (cx - r.left - ox) * s, view.y + (cy - r.top - oy) * s];
  };
  const zoomAt = (k, mx, my) => {
    const nw = Math.min(W, Math.max(W / 60, view.w / k));
    const f = nw / view.w;
    view = { x: mx - (mx - view.x) * f, y: my - (my - view.y) * f, w: nw, h: nw * H / W };
    clampView(); apply();
  };
  const fit = (b, pad = 0.15) => {
    const w = Math.max(b.width, b.height * W / H) * (1 + pad * 2);
    view = { x: b.x + b.width / 2 - w / 2, y: b.y + b.height / 2 - (w * H / W) / 2, w, h: w * H / W };
    clampView(); apply();
  };

  // ---- картограма
  let scheme;
  function setMetric({ value, format, categories, title }) {
    const vals = opts.items.map(value);
    scheme = classify(vals, { categories });
    scheme.format = format;
    for (const [k, p] of hrPaths) {
      const r = byId.get(k);
      const c = r ? scheme.cls(value(r)) : -2;
      p.style.fill = c === -2 ? '' : c < 0 ? `url(#${id}-na)` : categories ? catColor(categories, c) : `var(--seq${c + 1})`;
      p.classList.toggle('na', c === -1);
      p.dataset.v = r ? value(r) ?? '' : '';
    }
    const fmt = v => (format ? format(v) : String(v));
    const items = categories
      ? categories.map((c, k) => [catColor(categories, k), c.label])
      : (() => {
        const edges = [scheme.min, ...scheme.breaks, scheme.max];
        return edges.slice(0, -1).map((e, k) => [`var(--seq${k + 1})`, fmt(e) === fmt(edges[k + 1]) ? fmt(e) : `${fmt(e)} – ${fmt(edges[k + 1])}`]);
      })();
    const nNA = vals.filter(v => !isNum(v)).length;
    legend.innerHTML = `${title ? `<b>${esc(title)}</b>` : ''}${items.map(([c, l]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join('')}
      ${nNA ? `<span><i class="na-swatch"></i>немає даних (${nNA})</span>` : ''}${categories ? '' : '<span class="muted">класи — п’ятини громад</span>'}`;
    value_ = value;
  }
  let value_ = opts.value;
  setMetric(opts);

  // ---- підказка і виділення
  const showTip = (p, cx, cy) => {
    const r = byId.get(p.dataset.k);
    if (!r) return;
    const v = value_(r);
    tip.innerHTML = `<b>${esc(r.hromada)}</b><div class="xs muted">${esc(r.oblast)} область</div>
      <div>${esc(opts.metricName || 'Значення')}: <b>${isNum(v) ? esc(scheme.format ? scheme.format(v) : v) : 'немає даних'}</b></div>
      ${isNum(r.rank_OD) ? `<div class="xs muted">місце в країні за скринінговим індексом: ${r.rank_OD}</div>` : ''}`;
    tip.hidden = false;
    const box = el.querySelector('.map-stage').getBoundingClientRect();
    let x = cx - box.left + 14, y = cy - box.top + 14;
    if (x + tip.offsetWidth > box.width) x = cx - box.left - tip.offsetWidth - 10;
    if (y + tip.offsetHeight > box.height) y = cy - box.top - tip.offsetHeight - 10;
    tip.style.left = `${Math.max(4, x)}px`; tip.style.top = `${Math.max(4, y)}px`;
  };
  const hl = el.querySelector('.hl');
  // виділення однієї або кількох громад контуром (colors — кольори контурів для порівняння)
  const mark = (ks, colors = []) => {
    hl.innerHTML = '';
    [].concat(ks).forEach((k, i) => {
      const p = hrPaths.get(k);
      if (!p) return;
      const c = p.cloneNode(); c.removeAttribute('style'); c.removeAttribute('data-k');
      if (colors[i]) c.style.stroke = colors[i];
      hl.appendChild(c);
    });
  };
  let hover = null;
  svg.addEventListener('pointermove', e => {
    if (drag?.moved) return;
    const p = e.target.closest?.('.hr path');
    if (hover && hover !== p) hover.classList.remove('hover');
    hover = p;
    if (p) { p.classList.add('hover'); showTip(p, e.clientX, e.clientY); } else tip.hidden = true;
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; hover?.classList.remove('hover'); });

  // ---- масштаб і перетягування
  let drag = null;
  if (opts.interactive !== false) {
    svg.addEventListener('wheel', e => { e.preventDefault(); const [mx, my] = toMap(e.clientX, e.clientY); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, mx, my); }, { passive: false });
    svg.addEventListener('dblclick', e => { e.preventDefault(); const [mx, my] = toMap(e.clientX, e.clientY); zoomAt(e.shiftKey ? 0.5 : 2, mx, my); });
    svg.addEventListener('pointerdown', e => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY, v: { ...view }, moved: false, id: e.pointerId }; });
    window.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) { drag.moved = true; svg.setPointerCapture?.(drag.id); svg.classList.add('dragging'); tip.hidden = true; }
      const r = svg.getBoundingClientRect(), s = Math.max(view.w / r.width, view.h / r.height);
      view.x = drag.v.x - dx * s; view.y = drag.v.y - dy * s;
      clampView(); apply();
    });
    window.addEventListener('pointerup', () => { if (drag) { svg.classList.remove('dragging'); setTimeout(() => { drag = null; }, 0); } });
    el.querySelector('.map-zoom').addEventListener('click', e => {
      const z = e.target.closest('[data-z]')?.dataset.z;
      if (!z) return;
      if (z === 'reset') { view = { x: 0, y: 0, w: W, h: H }; apply(); return; }
      zoomAt(z === 'in' ? 1.6 : 1 / 1.6, view.x + view.w / 2, view.y + view.h / 2);
    });
    svg.addEventListener('keydown', e => {
      const step = view.w * 0.1;
      const k = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (k) { e.preventDefault(); view.x += k[0]; view.y += k[1]; clampView(); apply(); }
      else if (e.key === '+' || e.key === '=') zoomAt(1.4, view.x + view.w / 2, view.y + view.h / 2);
      else if (e.key === '-') zoomAt(1 / 1.4, view.x + view.w / 2, view.y + view.h / 2);
    });
  }
  svg.addEventListener('click', e => {
    if (drag?.moved) return;
    const p = e.target.closest?.('.hr path');
    if (p && byId.has(p.dataset.k)) opts.onClick?.(p.dataset.k);
  });

  // ---- фокус на області чи громаді
  function focusOblast(name) {
    for (const [n, p] of obPaths) p.classList.toggle('sel', n === name);
    svg.classList.toggle('dim', !!name);
    for (const [k, p] of hrPaths) p.classList.toggle('in', !!name && byId.get(k)?.oblast === name);
    if (!name) { view = { x: 0, y: 0, w: W, h: H }; apply(); return; }
    const p = obPaths.get(name);
    if (p) fit(p.getBBox(), 0.05);
  }
  function focusHromada(k, { zoom = true } = {}) {
    mark(k);
    const p = hrPaths.get(k);
    if (p && zoom) { const b = p.getBBox(); fit({ x: b.x, y: b.y, width: Math.max(b.width, W / 25), height: Math.max(b.height, H / 25) }, 0.4); }
  }
  function highlightMany(ks, colors) {
    mark(ks, colors);
    const boxes = ks.map(k => hrPaths.get(k)?.getBBox()).filter(Boolean);
    if (!boxes.length) return;
    const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y));
    const x1 = Math.max(...boxes.map(b => b.x + b.width)), y1 = Math.max(...boxes.map(b => b.y + b.height));
    fit({ x: x0, y: y0, width: Math.max(x1 - x0, W / 20), height: Math.max(y1 - y0, H / 20) }, 0.25);
  }
  if (opts.oblast) focusOblast(opts.oblast);
  if (opts.highlight) focusHromada(opts.highlight, { zoom: !opts.oblast });
  return { setMetric: m => { opts.metricName = m.title; setMetric(m); }, focusHromada, focusOblast, highlightMany, reset: () => focusOblast(''), source: geo.source };
}
