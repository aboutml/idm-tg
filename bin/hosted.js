#!/usr/bin/env node
// Запуск платформи на хостингу: слухає 0.0.0.0:$PORT, вхід за паролем (HTTP Basic Auth).
//   IDM_USER (за замовчуванням "idm"), IDM_PASSWORD (обов'язково), PORT (за замовчуванням 8080), IDM_DATA (папка даних, "data").
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../src/server.js';

const USER = process.env.IDM_USER || 'idm';
const PASS = process.env.IDM_PASSWORD;
if (!PASS) { console.error('Не задано IDM_PASSWORD'); process.exit(1); }
const expected = Buffer.from('Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64'));
const app = createApp({ dataDir: process.env.IDM_DATA || 'data' });

const ok = (h = '') => { const b = Buffer.from(h); return b.length === expected.length && crypto.timingSafeEqual(b, expected); };

http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (!ok(req.headers.authorization)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="IDM-TG", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Потрібен пароль');
  }
  return app(req, res);
}).listen(Number(process.env.PORT) || 8080, '0.0.0.0', () => console.log('IDM-TG hosted on', process.env.PORT || 8080));
