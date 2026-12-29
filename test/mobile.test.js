import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/library.js';
import { Mobile } from '../src/mobile.js';
import { createServer } from '../src/server.js';
import { defaults } from '../public/options.js';

function request(port, method, url, { body, cookie, host = '192.168.1.5' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path: url, headers: { Host: host, 'User-Agent': 'iPhone', ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw, json: /json/.test(res.headers['content-type']) ? JSON.parse(raw) : null }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fuji-'));
  const lib = new Library(dir), mobile = new Mobile(lib, 0, { wsl: true });
  t.after(async () => { mobile.stop(); await lib.close(); rmSync(dir, { recursive: true }); });
  await mobile.start();
  const { port } = mobile.server.address();
  return { lib, mobile, ask: (...a) => request(port, ...a) };
}
const pair = async ({ mobile, ask }) => {
  mobile.newCode();
  const r = await ask('POST', '/api/pair', { body: { code: mobile.status().code.value } });
  return { r, cookie: r.headers['set-cookie']?.[0].split(';')[0] };
};

test('sin emparejar no se ve nada, aunque la petición diga ser local', async (t) => {
  const s = await setup(t);
  assert.equal((await s.ask('GET', '/')).status, 200);
  for (const host of ['192.168.1.5', 'localhost', '127.0.0.1:4170']) for (const url of ['/api/photos', '/api/slots', `/img/thumb/${'a'.repeat(20)}`, '/api/nada'])
    assert.equal((await s.ask('GET', url, { host })).status, 401, `${host} ${url}`);
  assert.equal((await s.ask('POST', '/api/rate', { body: { id: 'x', rating: 1 }, cookie: 'fuji_device=inventado' })).status, 401);
  assert.equal((await s.ask('GET', '/', { host: 'malo.example' })).status, 403);
});

test('el código sirve una vez, caduca y limita los intentos', async (t) => {
  const s = await setup(t);
  const { r, cookie } = await pair(s);
  assert.equal(r.status, 200);
  assert.match(r.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await s.ask('GET', '/api/photos', { cookie })).status, 200);
  assert.equal(s.mobile.status().code, null);

  s.mobile.newCode();
  const good = s.mobile.status().code.value, bad = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await s.ask('POST', '/api/pair', { body: { code: bad } })).status, 403);
  assert.equal((await s.ask('POST', '/api/pair', { body: { code: good } })).status, 403, 'bloqueado tras 5 fallos');
  s.mobile.newCode();
  s.mobile.code.expires = Date.now() - 1;
  assert.equal((await s.ask('POST', '/api/pair', { body: { code: s.mobile.code.value } })).status, 403, 'caducado');

  const [device] = s.mobile.status().devices;
  assert.equal(device.name, 'iPhone');
  assert.ok(!JSON.stringify(s.lib.db.prepare('SELECT * FROM devices').all()).includes(cookie.split('=')[1]), 'solo se guarda la huella');
  s.mobile.forget(device.id);
  assert.equal((await s.ask('GET', '/api/photos', { cookie })).status, 401);
});

test('el móvil puntúa y crea recetas, pero no llega a carpetas ni programas', async (t) => {
  const s = await setup(t);
  const { cookie } = await pair(s);
  const id = 'a'.repeat(20);
  s.lib.db.prepare("INSERT INTO photos (id, stem, file, size, mtime, warnings) VALUES (?, '/f/1', '/f/1.RAF', 1, 1, '[]')").run(id);
  s.lib.scan.root = '/f';
  assert.equal((await s.ask('POST', '/api/rate', { cookie, body: { id, rating: 4 } })).status, 200);
  assert.equal((await s.ask('POST', '/api/recipes', { cookie, body: { name: 'Sofá', settings: defaults() } })).status, 200);
  const { json, raw } = await s.ask('GET', '/api/photos', { cookie });
  assert.deepEqual([json.photos[0].rating, json.recipes[0].name, json.open], [4, 'Sofá', true]);
  assert.ok(!raw.includes('/f'), 'no revela rutas del ordenador');
  for (const url of ['/api/scan', '/api/open', '/api/export', '/api/export-jpeg', '/api/import/start', '/api/xraw/send', '/api/mobile/code', '/api/recipe', '/api/albums/delete', '/toString'])
    assert.equal((await s.ask('POST', url, { cookie, body: {} })).status, 404, url);
});

test('se enciende y se apaga desde el ordenador', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fuji-'));
  const lib = new Library(dir), mobile = new Mobile(lib, 0, { wsl: true }), server = createServer(lib, mobile);
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(async () => { mobile.stop(); server.close(); await lib.close(); rmSync(dir, { recursive: true }); });
  const { port } = server.address();
  const ask = (method, url, body) => request(port, method, url, { body, host: 'localhost' });
  assert.equal((await ask('GET', '/api/mobile')).json.on, false);
  assert.equal((await ask('POST', '/api/mobile/code', {})).status, 400);
  const on = (await ask('POST', '/api/mobile/power', { on: true })).json;
  assert.match(on.code.value, /^\d{6}$/);
  assert.equal((await ask('POST', '/api/mobile/power', { on: false })).json.on, false);
  assert.equal(mobile.server, null);
  assert.equal((await request(port, 'GET', '/api/mobile', {})).status, 403, 'el puerto del ordenador sigue siendo solo local');
});
