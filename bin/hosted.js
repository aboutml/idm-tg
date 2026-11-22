#!/usr/bin/env node
// Запуск платформи на хостингу: слухає 0.0.0.0:$PORT, вхід за паролем (власна сторінка входу + cookie; також приймає HTTP Basic Auth).
//   IDM_USER (за замовчуванням "idm"), IDM_PASSWORD (обов'язково), PORT (за замовчуванням 8080), IDM_DATA (папка даних, "data").
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp } from '../src/server.js';

const USER = process.env.IDM_USER || 'idm';
const PASS = process.env.IDM_PASSWORD;
if (!PASS) { console.error('Не задано IDM_PASSWORD'); process.exit(1); }
const DATA = process.env.IDM_DATA || 'data';
// git не зберігає дати змін файлів, а платформа надає перевагу новішим файлам: відновлюємо оригінальні дати
try {
  const m = JSON.parse(fs.readFileSync(path.join(DATA, 'mtimes.json'), 'utf8'));
  for (const [f, t] of Object.entries(m)) { const fp = path.join(DATA, f); if (fs.existsSync(fp)) fs.utimesSync(fp, t, t); }
} catch (e) { console.warn('mtimes.json:', e.message); }
const app = createApp({ dataDir: DATA });

const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const TOKEN = crypto.createHmac('sha256', PASS).update(`idm-tg:${USER}`).digest('hex');
const COOKIE = 'idm_auth';
const MAX_AGE = 60 * 60 * 24 * 30;

const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p.length === 2));
function authed(req) {
  if (eq(cookies(req)[COOKIE] || '', TOKEN)) return true;
  const h = req.headers.authorization || '';
  if (h.startsWith('Basic ')) {
    const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
    return eq(u.trim(), USER) && eq(p.join(':').trim(), PASS);
  }
  return false;
}

const page = (err = '') => `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вхід · ГромадаПульс</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f7f7f4;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;border:1px solid #e3e3de;border-radius:12px;padding:28px;width:min(320px,90vw);box-shadow:0 2px 8px rgba(0,0,0,.05)}
h1{font-size:20px;margin:0 0 4px}p{color:#666;margin:0 0 18px;font-size:14px}label{display:block;font-size:14px;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccc;border-radius:8px;font-size:16px}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#3461a8;color:#fff;font-size:16px;cursor:pointer}.err{color:#b3261e;margin-top:12px;font-size:14px}</style></head>
<body><form method="post" action="/login"><h1>ГромадаПульс</h1><p>Вхід до платформи ІДМ-ТГ</p>
<label for="p">Пароль</label><input id="p" name="password" type="password" autocomplete="current-password" autofocus required>
<button type="submit">Увійти</button>${err ? `<div class="err">${err}</div>` : ''}</form></body></html>`;

function body(req) {
  return new Promise(resolve => { let s = ''; req.on('data', c => { s += c; if (s.length > 4096) req.destroy(); }); req.on('end', () => resolve(s)); });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/login') {
    if (req.method === 'POST') {
      const pw = new URLSearchParams(await body(req)).get('password') || '';
      if (eq(pw.trim(), PASS)) {
        res.writeHead(303, { Location: '/', 'Set-Cookie': `${COOKIE}=${TOKEN}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax` });
        return res.end();
      }
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(page('Невірний пароль'));
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page());
  }
  if (url.pathname === '/logout') {
    res.writeHead(303, { Location: '/login', 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0` });
    return res.end();
  }
  if (!authed(req)) {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { res.writeHead(303, { Location: '/login' }); return res.end(); }
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: 'Потрібен вхід' }));
  }
  return app(req, res);
}).listen(Number(process.env.PORT) || 8080, '0.0.0.0', () => console.log('IDM-TG hosted on', process.env.PORT || 8080));
