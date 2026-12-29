import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import path from 'node:path';

const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
export const isWsl = () => /microsoft/i.test(read('/proc/version'));

/** Acepta rutas de Windows cuando se ejecuta en WSL. */
export function normalizePath(p) {
  const clean = p.trim().replace(/^"|"$/g, '');
  const m = clean.match(/^([a-zA-Z]):[\\/]?(.*)$/);
  if (m && process.platform === 'linux') return path.join('/mnt', m[1].toLowerCase(), m[2].replaceAll('\\', '/'));
  return path.resolve(clean);
}

const isMounted = (letter) => read('/proc/mounts').split('\n').some((l) => l.split(' ')[1] === `/mnt/${letter}`);
export const mountCommand = (letter) => `sudo mkdir -p /mnt/${letter} && sudo mount -t drvfs ${letter.toUpperCase()}: /mnt/${letter}`;

/**
 * Comprueba que la carpeta existe y devuelve su ruta real. En WSL exige que la unidad esté montada:
 * si no, /mnt/e sería una carpeta corriente del disco de Linux y las copias acabarían ahí.
 */
export async function requireFolder(input, label) {
  if (typeof input !== 'string' || !input.trim()) throw new Error(`Indica ${label}`);
  const p = normalizePath(input);
  const letter = p.match(/^\/mnt\/([a-z])(?:\/|$)/)?.[1];
  if (letter && isWsl() && !isMounted(letter)) throw new Error(`La unidad ${letter.toUpperCase()}: no está montada en WSL. Ejecuta en una terminal: ${mountCommand(letter)}`);
  let s;
  try { s = await stat(p); } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`No encuentro ${label}: ${input}`);
    throw new Error(`No puedo leer ${label} (${e.code}).${letter ? ` Si has vuelto a conectar la unidad, ejecuta: sudo umount /mnt/${letter}; ${mountCommand(letter)}` : ''}`);
  }
  if (!s.isDirectory()) throw new Error(`No es una carpeta: ${input}`);
  return realpath(p);
}

/** Unidades extraíbles de Windows vistas desde WSL. En otros sistemas la ruta se escribe a mano. */
export async function removableDrives() {
  if (!isWsl()) return [];
  const script = 'ConvertTo-Json -Compress @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2 AND Size>0" | Select-Object DeviceID,VolumeName,Size)';
  const out = await new Promise((resolve) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 }, (err, stdout) => resolve(err ? '' : stdout));
    child.stdin?.end();
  });
  let rows = [];
  try { rows = [JSON.parse(out)].flat(2); } catch { /* sin PowerShell o sin unidades */ }
  return rows.filter((d) => /^[A-Z]:$/i.test(d?.DeviceID ?? '')).map((d) => {
    const letter = d.DeviceID[0].toLowerCase();
    return { path: `${d.DeviceID}\\`, name: d.VolumeName || 'Sin nombre', size: Number(d.Size), mount: isMounted(letter) ? null : mountCommand(letter) };
  });
}

/** Orden para abrir un fichero con el programa que el sistema le tiene asignado. */
export function openCommand(file, platform = isWsl() ? 'wsl' : process.platform) {
  if (platform === 'wsl') {
    const m = file.match(/^\/mnt\/([a-z])\/(.*)$/);
    if (!m) throw new Error('Solo se pueden abrir fotos que estén en una unidad de Windows');
    return ['explorer.exe', [`${m[1].toUpperCase()}:\\${m[2].replaceAll('/', '\\')}`]];
  }
  if (platform === 'win32') return ['explorer.exe', [file]];
  return [platform === 'darwin' ? 'open' : 'xdg-open', [file]];
}
export async function openFile(file) {
  await stat(file);
  const [cmd, args] = openCommand(file);
  return new Promise((resolve, reject) => {
    // explorer.exe devuelve 1 aunque funcione: solo importa que se haya podido lanzar.
    execFile(cmd, args, (e) => (e?.code === 'ENOENT' ? reject(new Error(`No encuentro ${cmd}`)) : resolve({ ok: true })));
  });
}
