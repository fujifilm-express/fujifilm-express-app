import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './http.js';
import { Mobile } from './mobile.js';
import { Library } from './library.js';
import { launchXraw, sendProfiles, xrawStatus } from './xraw.js';
import { normalizePath, openFile, removableDrives } from './paths.js';

const STATIC = { '/': 'index.html', ...Object.fromEntries(['app.js', 'options.js', 'stats.js', 'filter.js', 'collection-view.js', 'develop.js', 'retouch-view.js',
  'xraw-view.js', 'import-view.js', 'stats-view.js', 'recipe-view.js', 'phone-view.js', 'style.css'].map((f) => [`/${f}`, f])) };
// Solo local: evita que otra web abierta en el navegador use esta API.
const localOnly = (req) => (['localhost', '127.0.0.1'].includes((req.headers.host ?? '').replace(/:\d+$/, '')) ? null : [403, 'Solo acceso local']);

export function createServer(lib, mobile = new Mobile(lib, 4171)) {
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
    'GET /api/mobile': () => mobile.status(),
    'GET /api/mobile/network': () => mobile.network(),
    'POST /api/mobile/power': async (b) => { if (b.on === true) { await mobile.start(); if (!mobile.status().devices.length) mobile.newCode(); } else mobile.stop(); return mobile.status(); },
    'POST /api/mobile/code': () => { mobile.newCode(); return mobile.status(); },
    'POST /api/mobile/forget': (b) => { mobile.forget(b.id); return mobile.status(); },
    'GET /api/cards': () => removableDrives(),
    'GET /api/import': () => lib.importer.state,
    'POST /api/import/read': (b) => lib.importer.read(b),
    'POST /api/import/start': (b) => lib.importer.start(b.days),
    'POST /api/import/cancel': () => lib.importer.cancel(),
    'POST /api/export': (b) => lib.exportXmp(normalizePath(String(b.root ?? ''))),
  };
  return createApp({ lib, files: STATIC, routes, check: localOnly });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lib = new Library(process.env.FUJI_DATA ?? path.join(os.homedir(), '.local/share/fuji-companion'));
  const port = Number(process.env.PORT ?? 4170);
  const mobile = new Mobile(lib, port + 1);
  const server = createServer(lib, mobile);
  server.listen(port, '127.0.0.1', () => console.log(`Fuji Companion en http://localhost:${port}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, async () => {
    mobile.stop(); server.close(); server.closeAllConnections();
    await lib.close(); process.exit(0);
  });
}
