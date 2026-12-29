// Convierte recetas en perfiles .FP1 de FUJIFILM X RAW STUDIO. El programa oficial habla con la cámara; aquí solo se escriben archivos.
// Formato según petabyt/fp (MIT) y perfiles reales. Los datos de la cámara salen de un perfil creado por el propio programa.
import { spawn } from 'node:child_process';
import { access, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isWsl } from './paths.js';

const MODEL = 'X-T4';
const PREFIX = 'FujiCompanion_'; // solo se reescriben archivos que empiezan así
const FILM = { Provia: 'Provia', Velvia: 'Velvia', Astia: 'Astia', 'Classic Chrome': 'Classic', 'Classic Negative': 'ClassicNEGA', 'Pro Neg. Hi': 'NEGAhi', 'Pro Neg. Std': 'NEGAStd',
  Eterna: 'Eterna', 'Eterna Bleach Bypass': 'BleachBypass', Acros: 'Acros', 'Acros+Ye': 'AcrosYe', 'Acros+R': 'AcrosR', 'Acros+G': 'AcrosG',
  Monochrome: 'BW', 'Monochrome+Ye': 'BYe', 'Monochrome+R': 'BR', 'Monochrome+G': 'BG', Sepia: 'Sepia' };
const WB = { Auto: 'Auto', 'Auto (white priority)': 'Auto_White', 'Auto (ambiance priority)': 'Auto_Ambience', Daylight: 'Daylight', Cloudy: 'Shade',
  'Daylight Fluorescent': 'FLight1', 'Day White Fluorescent': 'FLight2', 'White Fluorescent': 'FLight3', Incandescent: 'Incand', Underwater: 'UWater' };
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Valores del perfil para una receta, con avisos sobre lo que no se traduce tal cual. */
export function profileValues(r) {
  const notes = [];
  const film = FILM[r.simulation], kelvin = /^\d+K$/.test(r.whiteBalance ?? ''), wb = kelvin ? 'Temperature' : WB[r.whiteBalance];
  if (!film) throw new Error(`simulación no compatible (${r.simulation})`);
  if (!wb) throw new Error(`balance de blancos no compatible (${r.whiteBalance})`);
  if (/^Prioridad/.test(r.dynamicRange ?? '')) throw new Error('la prioridad de rango dinámico no se puede pasar a un perfil');
  let range = r.dynamicRange?.match(/^DR(100|200|400)$/)?.[1];
  if (!range) { range = '100'; notes.push('rango dinámico Auto: va como DR100'); }
  if (r.monoMagentaGreen) notes.push('comprueba el tono magenta/verde en el programa');
  const [rough, size] = (r.grain ?? 'Off').toUpperCase().split(' ');
  const n = (v) => String(v ?? 0);
  return { notes, values: {
    ExposureBias: '0', DynamicRange: range, WideDRange: '0', FilmSimulation: film, BlackImageTone: n(r.monoWarmCool), MonochromaticColor_RG: n(r.monoMagentaGreen),
    GrainEffect: rough, GrainEffectSize: size ?? 'SMALL', ChromeEffect: r.colorChrome.toUpperCase(), ColorChromeBlue: r.colorChromeBlue.toUpperCase(),
    WBShootCond: 'OFF', WhiteBalance: wb, WBShiftR: n(r.wbRed), WBShiftB: n(r.wbBlue), WBColorTemp: kelvin ? r.whiteBalance : '0K',
    HighlightTone: n(r.highlight), ShadowTone: n(r.shadow), Color: n(r.color), Sharpness: n(r.sharpness), NoisReduction: n(r.noiseReduction), Clarity: n(r.clarity),
  } };
}

/** Cambia en la plantilla solo el nombre y los ajustes de la receta; todo lo demás queda como lo escribió el programa. */
export function buildProfile(template, name, recipe) {
  const { values, notes } = profileValues(recipe);
  let xml = template;
  const put = (re, text, what) => { if (!re.test(xml)) throw new Error(`el perfil de partida no tiene ${what}`); xml = xml.replace(re, () => text); };
  put(/(?<=<PropertyGroup\b[^>]*\blabel=")[^"]*/, escape(name), 'nombre');
  for (const [tag, value] of Object.entries(values)) put(new RegExp(`<${tag}\\s*/>|<${tag}>[^<]*</${tag}>`), `<${tag}>${value}</${tag}>`, tag);
  if (/<SourceFileName>/.test(xml)) xml = xml.replace(/<SourceFileName>[^<]*<\/SourceFileName>/, '<SourceFileName/>');
  return { xml, notes };
}

const isTemplate = (xml) => /<ConversionProfile\b/.test(xml) && new RegExp(`<PropertyGroup\\b[^>]*\\bdevice="${MODEL}"`).test(xml)
  && /<SerialNumber>[^<\s][^<]*<\/SerialNumber>/.test(xml) && /<IOPCode>[^<\s]+<\/IOPCode>/.test(xml);

const exists = (f) => access(f).then(() => true, () => false);

async function profileFolder() {
  if (process.env.FUJI_XRAW) return process.env.FUJI_XRAW;
  const tail = 'com.fujifilm.denji/X_RAW_STUDIO';
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support', tail);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? '', tail);
  if (!isWsl()) return null;
  const found = [];
  for (const u of await readdir('/mnt/c/Users').catch(() => [])) { const f = path.join('/mnt/c/Users', u, 'AppData/Local', tail); if (await exists(f)) found.push(f); }
  if (found.length > 1) throw new Error('Hay X RAW Studio en varios usuarios de Windows. Indica la carpeta de perfiles con la variable FUJI_XRAW');
  return found[0] ?? null;
}

async function findTemplate(folder) {
  const files = [];
  for (const name of await readdir(folder)) if (/\.fp1$/i.test(name)) files.push({ name, own: name.startsWith(PREFIX), time: (await stat(path.join(folder, name))).mtimeMs });
  // Mejor uno hecho por el programa; si ya se borró, sirve cualquiera de los generados a partir de él.
  for (const f of files.sort((a, b) => a.own - b.own || b.time - a.time)) {
    const xml = await readFile(path.join(folder, f.name), 'utf8');
    if (isTemplate(xml)) return { name: f.name, xml };
  }
  return null;
}

const PROGRAM = '/mnt/c/Program Files/FUJIFILM X RAW STUDIO/FUJIFILM_X_RAW_STUDIO.exe';

export async function xrawStatus() {
  const folder = await profileFolder();
  const ready = !!folder && (await exists(folder));
  return { installed: ready, template: ready ? (await findTemplate(folder))?.name ?? null : null, canLaunch: isWsl() && (await exists(PROGRAM)) };
}

/** Escribe un perfil por receta. Los que no se puedan traducir se devuelven en skipped con el motivo. */
export async function sendProfiles(recipes) {
  if (!recipes.length) throw new Error('Elige alguna receta');
  const folder = await profileFolder();
  if (!folder || !(await exists(folder))) throw new Error('No encuentro la carpeta de perfiles de X RAW Studio');
  const template = await findTemplate(folder);
  if (!template) throw new Error(`Falta un perfil de tu ${MODEL} creado con X RAW Studio`);
  const result = { written: [], skipped: [] }, used = new Set();
  for (const { name, settings } of recipes) {
    try {
      const { xml, notes } = buildProfile(template.xml, name, settings);
      const base = PREFIX + (name.replace(/−/g, '-').replace(/[^\p{L}\p{N} ._+-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '') || 'Receta');
      let file = base;
      for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}_${n}`;
      used.add(file.toLowerCase());
      const target = path.join(folder, `${file}.FP1`), tmp = `${target}.tmp`;
      try { await writeFile(tmp, xml); await rename(tmp, target); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
      result.written.push({ name, notes });
    } catch (e) { result.skipped.push({ name, reason: e.message }); }
  }
  return result;
}

export async function launchXraw() {
  if (!isWsl() || !(await exists(PROGRAM))) throw new Error('Ábrelo desde el menú de inicio');
  return new Promise((resolve, reject) => {
    const child = spawn(PROGRAM, [], { cwd: path.dirname(PROGRAM), detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('No he podido abrir X RAW Studio')));
    child.once('spawn', () => { child.unref(); resolve({ ok: true }); });
  });
}
