// Межі громад для мапи платформи: зіставлення з КАТОТТГ, проєкція, спрощення, компактні SVG-шляхи.
//
// Джерело меж — набір OCHA/HDX «Ukraine — Subnational Administrative Boundaries» (cod-ab-ukr, ADM3 = громади),
// ліцензія CC BY-IGO. Код adm3_pcode (UA0502001) — це перші 9 символів коду КАТОТТГ громади
// (UA05020010000053508): область 05, район 02, громада 001.

const normName = s => String(s ?? '').toLowerCase().replace(/[’ʼ`ʹ']/g, "'").replace(/\s+/g, ' ').trim();
/** Назва громади без типу: «Вінницька міська» → «вінницька». */
export const bareName = s => normName(s).replace(/\s+(міська|селищна|сільська)(\s+(територіальна\s+)?громада)?$/, '');
const oblastStem = s => normName(s).replace(/^м\.\s*/, '').split(' ')[0].slice(0, 5);

/**
 * Зіставляє громади таблиці відповідностей із полігонами ADM3: спершу за кодом (префікс КАТОТТГ = adm3_pcode),
 * потім — за назвою й областю. Повертає { byKatottg: Map, byCode, byName, leftovers, unused }.
 */
export function joinBoundaries(features, hromadas) {
  const byPcode = new Map(features.map(f => [f.properties.adm3_pcode, f]));
  const used = new Set();
  const byKatottg = new Map();
  let byCode = 0, byName = 0;
  const rest = [];
  for (const h of hromadas) {
    const f = byPcode.get(String(h.katottg ?? '').slice(0, 9));
    if (f && !used.has(f)) { byKatottg.set(h.katottg, f); used.add(f); byCode++; } else rest.push(h);
  }
  const leftovers = [];
  for (const h of rest) {
    const name = bareName(h.hromada), stem = oblastStem(h.oblast);
    const cands = features.filter(f => !used.has(f) && bareName(f.properties.adm3_name1) === name
      && (!stem || oblastStem(f.properties.adm1_name1) === stem));
    if (cands.length === 1) { byKatottg.set(h.katottg, cands[0]); used.add(cands[0]); byName++; } else leftovers.push(h);
  }
  return { byKatottg, byCode, byName, leftovers, unused: features.filter(f => !used.has(f)) };
}

/** Спрощення лінії алгоритмом Дугласа — Пекера (точки — масиви [x, y]). */
export function simplify(points, tol) {
  if (points.length <= 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], [bx, by] = points[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let best = -1, bestD = t2;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      let d;
      if (!len2) d = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

const polygons = geom => (geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []);

/** Проєкція: рівнопроміжна циліндрична з масштабом за середньою широтою України, у цілих одиницях. */
export function projection(features, width) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const f of features) for (const poly of polygons(f.geometry)) for (const [lon, lat] of poly[0]) {
    x0 = Math.min(x0, lon); x1 = Math.max(x1, lon); y0 = Math.min(y0, lat); y1 = Math.max(y1, lat);
  }
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const s = width / ((x1 - x0) * k);
  return { width, height: Math.ceil((y1 - y0) * s), project: ([lon, lat]) => [Math.round((lon - x0) * k * s), Math.round((y1 - lat) * s)] };
}

/** Шлях фігури: усі кільця полігонів, спрощені; найбільше кільце зберігається завжди. */
export function geometryPath(geom, project, tol) {
  const rings = [];
  for (const poly of polygons(geom)) poly.forEach(r => rings.push(r.map(project)));
  if (!rings.length) return '';
  let start = [0, 0];
  const parts = [];
  const areaOf = r => Math.abs(r.reduce((a, [x, y], i) => { const [nx, ny] = r[(i + 1) % r.length]; return a + x * ny - nx * y; }, 0) / 2);
  const biggest = rings.reduce((a, r) => (areaOf(r) > areaOf(a) ? r : a));
  for (const r of rings) {
    let s = simplify(r, tol).filter((p, i, arr) => i === 0 || p[0] !== arr[i - 1][0] || p[1] !== arr[i - 1][1]);
    if (s.length > 1 && s[0][0] === s[s.length - 1][0] && s[0][1] === s[s.length - 1][1]) s = s.slice(0, -1);
    if (s.length < 3) { if (r !== biggest) continue; s = r.slice(0, 3); }
    // кільця кодуються послідовно; після «z» поточна точка повертається до початку кільця
    parts.push(relRing(s, start));
    start = s[0];
  }
  return parts.join('');
}

/** Кільце як компактний відносний SVG-шлях «m12 3l1-2 3 0z» від поточної точки start. */
function relRing(pts, start) {
  const num = (v, first) => (first || v < 0 ? String(v) : ` ${v}`);
  let d = `m${pts[0][0] - start[0]}${num(pts[0][1] - start[1])}`;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
    d += (i === 1 ? `l${dx}` : num(dx)) + num(dy);
  }
  return `${d}z`;
}

/**
 * Готує дані мапи: { width, height, hromadas: [{ k, d }], oblasts: [{ n, d }], source }.
 * adm3/adm1 — GeoJSON FeatureCollection; hromadas — рядки таблиці відповідностей.
 */
export function buildMap(adm3, adm1, hromadas, { width = 3000, tol = 0.5, tolOblast = 1, source = {} } = {}) {
  const join = joinBoundaries(adm3.features, hromadas);
  const { project, height } = projection(adm1.features, width);
  const out = {
    width, height, source,
    hromadas: [...join.byKatottg].map(([k, f]) => ({ k, d: geometryPath(f.geometry, project, tol) })),
    oblasts: adm1.features.map(f => ({ n: f.properties.adm1_name1, d: geometryPath(f.geometry, project, tolOblast) })),
  };
  return { map: out, join };
}

/**
 * Сусідство громад (спільна межа): полігони, що мають щонайменше дві спільні вершини
 * (координати округлено до 1e-5°, ≈1 м). Повертає { КАТОТТГ: [КАТОТТГ сусідів] }.
 */
export function neighbours(byKatottg) {
  const owners = new Map();
  for (const [k, f] of byKatottg) {
    const seen = new Set();
    for (const poly of polygons(f.geometry)) for (const ring of poly) for (const [x, y] of ring) {
      const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const o = owners.get(key);
      if (o) o.push(k); else owners.set(key, [k]);
    }
  }
  const shared = new Map();
  for (const o of owners.values()) {
    if (o.length < 2) continue;
    for (let i = 0; i < o.length; i++) for (let j = i + 1; j < o.length; j++) {
      const key = o[i] < o[j] ? `${o[i]}|${o[j]}` : `${o[j]}|${o[i]}`;
      shared.set(key, (shared.get(key) ?? 0) + 1);
    }
  }
  const out = Object.fromEntries([...byKatottg.keys()].map(k => [k, []]));
  for (const [key, n] of shared) {
    if (n < 2) continue;
    const [a, b] = key.split('|');
    out[a].push(b); out[b].push(a);
  }
  return out;
}
