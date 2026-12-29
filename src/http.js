import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

const PUBLIC = path.join(import.meta.dirname, '../public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

/**
 * Servidor común del ordenador y del móvil. files: ruta -> fichero de public (sin datos personales, siempre accesibles).
 * check(req, ruta) devuelve [código, mensaje] para rechazar la petición, o nada para aceptarla.
 */
export function createApp({ lib, files, routes, check }) {
  return http.createServer(async (req, res) => {
    const headers = {};
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', ...headers, ...extra });
      res.end(body);
    };
    const json = (code, data) => send(code, 'application/json', JSON.stringify(data));
    try {
      const url = new URL(req.url, 'http://localhost');
      const file = req.method === 'GET' && Object.hasOwn(files, url.pathname) ? files[url.pathname] : null;
      const denied = check(req, file ? null : url.pathname);
      if (denied) return json(denied[0], { error: denied[1] });
      if (file) return send(200, `${TYPES[path.extname(file)]}; charset=utf-8`, await readFile(path.join(PUBLIC, file)));
      const img = url.pathname.match(/^\/img\/(thumb|large|base)\/([0-9a-f]{20})$/);
      if (req.method === 'GET' && img) {
        const preview = await lib.preview(img[2], img[1]);
        if (!preview) return json(404, { error: 'No existe' });
        return send(200, 'image/jpeg', await readFile(preview), { 'Cache-Control': 'private, max-age=31536000, immutable' });
      }
      const key = `${req.method} ${url.pathname}`;
      if (!Object.hasOwn(routes, key)) return json(404, { error: 'No existe' });
      let body = {};
      if (req.method === 'POST') {
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return json(415, { error: 'Se espera JSON' });
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 1e6) return json(413, { error: 'Demasiado grande' }); }
        body = JSON.parse(raw) ?? {};
      }
      json(200, await routes[key](body, url.searchParams, { req, headers }));
    } catch (e) {
      json(e.status ?? 400, { error: e.code === 'ENOENT' ? 'No encuentro esa ruta' : e.message });
    }
  });
}
