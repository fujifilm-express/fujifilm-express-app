import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Library } from './library.js';
import { launchXraw, sendProfiles, xrawStatus } from './xraw.js';
import { normalizePath, openFile, removableDrives } from './paths.js';

const PUBLIC = path.join(import.meta.dirname, '../public');
const STATIC = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/options.js': ['options.js', 'text/javascript'], '/stats.js': ['stats.js', 'text/javascript'],
  '/filter.js': ['filter.js', 'text/javascript'], '/collection-view.js': ['collection-view.js', 'text/javascript'],
  '/develop.js': ['develop.js', 'text/javascript'], '/retouch-view.js': ['retouch-view.js', 'text/javascript'],
  '/xraw-view.js': ['xraw-view.js', 'text/javascript'],
  '/import-view.js': ['import-view.js', 'text/javascript'], '/stats-view.js': ['stats-view.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };

export function createServer(lib) {
  const routes = {
    'GET /api/status': () => lib.scan,
    'GET /api/photos': (_, q) => lib.list(q.get('root') ? normalizePath(q.get('root')) : null),
    'POST /api/scan': async (b) => ({ root: await lib.startScan(String(b.path ?? '')) }),
    'POST /api/rate': (b) => { lib.rate(b.id, b.rating); return { ok: true }; },
    'POST /api/recipe': (b) => { lib.nameRecipe(b.signature, b.name); return { ok: true }; },
    'GET /api/slots': () => lib.slotList(),
    'POST /api/slot': (b) => lib.setSlot(b.slot, typeof b.signature === 'string' ? b.signature : null),
    'POST /api/slots/fill': (b) => lib.fillSlots(normalizePath(String(b.root ?? ''))),
    'POST /api/recipes': (b) => lib.saveRecipe(b.name, b.settings, typeof b.replaces === 'string' ? b.replaces : null),
    'POST /api/albums': (b) => lib.collection.saveAlbum(b),
    'POST /api/albums/delete': (b) => lib.collection.deleteAlbum(b.id),
    'POST /api/albums/photos': (b) => lib.collection.setAlbum(b),
    'POST /api/tags': (b) => lib.collection.setTag(b),
    'POST /api/edit': (b) => lib.saveEdit(b.id, b.edit),
    'POST /api/edit/paste': (b) => lib.pasteTone(b.photos, b.edit),
    'POST /api/export-jpeg': (b) => lib.exportPhoto(b),
    'POST /api/open': (b) => openFile(lib.filePath(b.id)),
    'GET /api/xraw': () => xrawStatus(),
    'POST /api/xraw/send': (b) => {
      if (!Array.isArray(b.signatures)) throw new Error('Datos no válidos');
      return sendProfiles(lib.list(b.root ? normalizePath(b.root) : null).recipes.filter((r) => b.signatures.includes(r.signature)));
    },
    'POST /api/xraw/launch': () => launchXraw(),
    'GET /api/cards': () => removableDrives(),
    'GET /api/import': () => lib.importer.state,
    'POST /api/import/read': (b) => lib.importer.read(b),
    'POST /api/import/start': (b) => lib.importer.start(b.days),
    'POST /api/import/cancel': () => lib.importer.cancel(),
    'POST /api/export': (b) => lib.exportXmp(normalizePath(String(b.root ?? ''))),
  };
  return http.createServer(async (req, res) => {
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', ...extra });
      res.end(body);
    };
    const json = (code, data) => send(code, 'application/json', JSON.stringify(data));
    try {
      // Solo local: evita que otra web abierta en el navegador use esta API.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (!['localhost', '127.0.0.1'].includes(host)) return json(403, { error: 'Solo acceso local' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
        const [file, type] = STATIC[url.pathname];
        return send(200, `${type}; charset=utf-8`, await readFile(path.join(PUBLIC, file)));
      }
      const img = url.pathname.match(/^\/img\/(thumb|large|base)\/([0-9a-f]{20})$/);
      if (req.method === 'GET' && img) {
        const file = await lib.preview(img[2], img[1]);
        if (!file) return json(404, { error: 'No existe' });
        return send(200, 'image/jpeg', await readFile(file), { 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return json(404, { error: 'No existe' });
      let body = {};
      if (req.method === 'POST') {
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return json(415, { error: 'Se espera JSON' });
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 1e6) return json(413, { error: 'Demasiado grande' }); }
        body = JSON.parse(raw);
      }
      json(200, await route(body, url.searchParams));
    } catch (e) {
      json(400, { error: e.code === 'ENOENT' ? 'No encuentro esa ruta' : e.message });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lib = new Library(process.env.FUJI_DATA ?? path.join(os.homedir(), '.local/share/fuji-companion'));
  const port = Number(process.env.PORT ?? 4170);
  const server = createServer(lib);
  server.listen(port, '127.0.0.1', () => console.log(`Fuji Companion en http://localhost:${port}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, async () => {
    server.close(); server.closeAllConnections();
    await lib.close(); process.exit(0);
  });
}
