// Acceso desde el móvil. Va en un puerto aparte del de escritorio: las conexiones de la wifi llegan reenviadas por Windows
// y parecen locales, así que aquí se exige siempre un dispositivo emparejado y solo existen las rutas de esta lista.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { execFile } from 'node:child_process';
import os from 'node:os';
import { createApp } from './http.js';
import { isWsl } from './paths.js';

const FILES = { '/': 'mobile.html', ...Object.fromEntries(['mobile.js', 'mobile.css', 'filter.js', 'options.js', 'collection-view.js', 'recipe-view.js'].map((f) => [`/${f}`, f])) };
const COOKIE = 'fuji_device', DAYS = 180, CODE_MINUTES = 5, MAX_TRIES = 5;
const RULE = 'Fuji Companion';
const hash = (t) => createHash('sha256').update(t).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });

export class Mobile {
  /** port: donde escucha la app; publicPort: el que abre Windows hacia la wifi (en WSL no puede ser el mismo). */
  constructor(lib, port, { wsl = isWsl() } = {}) {
    Object.assign(this, { lib, port, wsl, publicPort: wsl ? port + 1 : port, server: null, code: null });
    lib.db.exec('CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL)');
  }

  async start() {
    if (this.server) return;
    const server = createApp({ lib: this.lib, files: FILES, routes: this.#routes(), check: (req, route) => this.#check(req, route) });
    await new Promise((resolve, reject) => {
      server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`El puerto ${this.port} está ocupado por otro programa`) : e));
      server.listen(this.port, this.wsl ? '127.0.0.1' : '0.0.0.0', resolve);
    });
    this.server = server;
  }

  stop() {
    this.code = null;
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  newCode() {
    if (!this.server) throw new Error('Activa primero el acceso desde el móvil');
    this.code = { value: String(randomInt(1e6)).padStart(6, '0'), expires: Date.now() + CODE_MINUTES * 60e3, tries: 0 };
  }

  #liveCode() {
    if (this.code && (this.code.expires < Date.now() || this.code.tries >= MAX_TRIES)) this.code = null;
    return this.code;
  }

  pair(input, agent = '') {
    const code = this.#liveCode();
    if (!code) throw fail(403, 'El código ha caducado. Pide otro en el ordenador');
    if (String(input ?? '').replace(/\s/g, '') !== code.value) {
      code.tries++;
      throw fail(403, this.#liveCode() ? 'Ese código no es correcto' : 'Demasiados intentos. Pide otro código en el ordenador');
    }
    this.code = null; // cada código sirve para un solo dispositivo
    const token = randomBytes(32).toString('base64url'), now = Date.now();
    const name = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : 'Navegador';
    this.lib.db.prepare('INSERT INTO devices (token, name, created, seen) VALUES (?, ?, ?, ?)').run(hash(token), name, now, now);
    return token;
  }

  forget(id) {
    if (!Number.isInteger(id) || !this.lib.db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes) throw new Error('Dispositivo desconocido');
  }

  #paired(req) {
    const token = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!token) return false;
    const d = this.lib.db.prepare('SELECT * FROM devices WHERE token = ?').get(hash(token));
    if (!d || d.created < Date.now() - DAYS * 864e5) return false;
    if (Date.now() - d.seen > 60e3) this.lib.db.prepare('UPDATE devices SET seen = ? WHERE id = ?').run(Date.now(), d.id);
    return true;
  }

  #check(req, route) {
    // Solo por dirección IP: un dominio ajeno que apunte a esta máquina no puede usar la API.
    if (!/^(\d{1,3}(\.\d{1,3}){3}|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return [403, 'Entra con la dirección que muestra el ordenador'];
    if (route && route !== '/api/pair' && !this.#paired(req)) return [401, 'Este móvil no está emparejado'];
  }

  #routes() {
    const { lib } = this;
    return {
      'POST /api/pair': (b, _, { req, headers }) => {
        const token = this.pair(b.code, req.headers['user-agent']);
        headers['Set-Cookie'] = `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DAYS * 86400}`;
        return { ok: true };
      },
      'GET /api/photos': () => { const { root, ...data } = lib.list(lib.scan.root); return { ...data, open: !!root }; },
      'GET /api/slots': () => lib.slotList(),
      'POST /api/rate': (b) => { lib.rate(b.id, b.rating); return { ok: true }; },
      'POST /api/albums': (b) => lib.collection.saveAlbum({ name: b.name }),
      'POST /api/albums/photos': (b) => lib.collection.setAlbum(b),
      'POST /api/tags': (b) => lib.collection.setTag(b),
      'POST /api/recipes': (b) => lib.saveRecipe(b.name, b.settings),
    };
  }

  /** Estado para la ventana del ordenador. */
  status() {
    const code = this.#liveCode();
    return { on: !!this.server, code: code && { value: code.value, expires: code.expires },
      devices: this.lib.db.prepare('SELECT id, name, seen FROM devices WHERE created >= ? ORDER BY seen DESC').all(Date.now() - DAYS * 864e5) };
  }

  /** Dirección para el móvil y, en WSL, si Windows ya reenvía el puerto. No cambia nada del sistema. */
  async network() {
    const url = (ip) => (ip ? `http://${ip}:${this.publicPort}` : null);
    if (!this.wsl) {
      const ip = Object.entries(os.networkInterfaces()).filter(([n]) => !/^(docker|br-|veth|tailscale|utun)/.test(n)).flatMap(([, a]) => a).find((a) => a.family === 'IPv4' && !a.internal)?.address;
      return { url: url(ip), forwarded: true };
    }
    // Un socket UDP «conectado» no envía nada: solo revela qué dirección usa Windows para salir a la red.
    const script = "$u = New-Object Net.Sockets.UdpClient('192.0.2.1', 9); 'ip=' + $u.Client.LocalEndPoint.Address; $u.Close(); netsh interface portproxy show v4tov4";
    const out = await new Promise((resolve) => {
      const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 }, (_, stdout) => resolve(stdout ?? ''));
      child.stdin?.end();
    });
    const { publicPort: p, port } = this;
    return {
      url: url(out.match(/ip=(\d+(?:\.\d+){3})/)?.[1]), forwarded: new RegExp(`^\\S+\\s+${p}\\s+127\\.0\\.0\\.1\\s+${port}\\s*$`, 'm').test(out),
      setup: [`netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=${p} connectaddress=127.0.0.1 connectport=${port}`,
        `New-NetFirewallRule -DisplayName "${RULE}" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${p} -RemoteAddress LocalSubnet`].join('\n'),
      undo: [`netsh interface portproxy delete v4tov4 listenaddress=0.0.0.0 listenport=${p}`, `Remove-NetFirewallRule -DisplayName "${RULE}"`].join('\n'),
    };
  }
}
