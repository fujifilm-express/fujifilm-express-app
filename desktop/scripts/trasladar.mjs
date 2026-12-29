// Copia la biblioteca de la versión de WSL a la app de Windows. La original solo se lee y no se pisa una que ya exista.
// La app convierte las rutas /mnt/c/… a C:\… la primera vez que la abre.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const from = path.join(process.env.FUJI_DATA ?? path.join(os.homedir(), '.local/share/fuji-companion'), 'library.db');
const local = execFileSync('cmd.exe', ['/c', 'echo %LOCALAPPDATA%'], { cwd: '/mnt/c', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const folder = process.argv[2] ?? path.join(execFileSync('wslpath', [local], { encoding: 'utf8' }).trim(), 'Fuji Companion');
const to = path.join(folder, 'library.db');
if (!existsSync(from)) throw new Error(`No hay biblioteca en ${from}`);
if (existsSync(to)) throw new Error(`Ya existe ${to}: no la sustituyo`);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'fuji-'));
try {
  const db = new DatabaseSync(from, { readOnly: true });
  db.prepare('VACUUM INTO ?').run(path.join(tmp, 'library.db')); // copia coherente aunque la app esté abierta
  db.close();
  mkdirSync(folder, { recursive: true });
  copyFileSync(path.join(tmp, 'library.db'), to);
  console.log(`Biblioteca copiada a ${to}`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
