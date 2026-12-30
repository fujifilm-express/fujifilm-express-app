// Valores posibles de una receta en la X-T4. Lo comparten el servidor y el navegador:
// una receta escrita a mano debe quedar idéntica a la que se lee de los RAF.
import { tr } from './i18n.js';

const COLOR_SIMS = [
  [/provia/i, 'Provia'], [/astia/i, 'Astia'], [/velvia/i, 'Velvia'],
  [/classic chrome/i, 'Classic Chrome'], [/classic neg/i, 'Classic Negative'],
  [/bleach/i, 'Eterna Bleach Bypass'], [/eterna/i, 'Eterna'],
  [/pro neg.*hi/i, 'Pro Neg. Hi'], [/pro neg.*st/i, 'Pro Neg. Std'],
];
export const colorSimulation = (text) => COLOR_SIMS.find(([re]) => re.test(text))?.[1] ?? null;
export function monoSimulation(text) {
  const base = /acros/i.test(text) ? 'Acros' : /sepia/i.test(text) ? 'Sepia' : /b&w|monochrome/i.test(text) ? 'Monochrome' : null;
  if (!base || base === 'Sepia') return base;
  const f = text.match(/\b(red|green|yellow)\b/i)?.[1][0].toLowerCase() ?? text.match(/\+\s*(r|g|ye)\b/i)?.[1].toLowerCase()[0];
  return base + (f ? '+' + { r: 'R', g: 'G', y: 'Ye' }[f] : '');
}
export const isMono = (sim) => /^(Acros|Monochrome|Sepia)/.test(sim);
export const isPriority = (dr) => /^Prioridad/.test(dr ?? '');

const strength = [['Off', tr('No')], ['Weak', tr('Débil')], ['Strong', tr('Fuerte')]];
const same = (list) => list.map((v) => [v, v]);
const mono = (base) => [base, `${base}+Ye`, `${base}+R`, `${base}+G`];
export const WHITE_BALANCES = [['Auto', 'Auto'], ['Auto (white priority)', tr('Auto, prioridad blanco')], ['Auto (ambiance priority)', tr('Auto, prioridad ambiente')],
  ['Kelvin', tr('Temperatura (K)')], ['Daylight', tr('Luz de día')], ['Cloudy', tr('Sombra')], ['Daylight Fluorescent', tr('Fluorescente 1')],
  ['Day White Fluorescent', tr('Fluorescente 2')], ['White Fluorescent', tr('Fluorescente 3')], ['Incandescent', tr('Incandescente')], ['Underwater', tr('Submarino')]];

/** En el orden del menú de la cámara. range = [mín, máx, paso]. */
export const FIELDS = [
  { key: 'simulation', label: tr('Simulación'), options: same([...COLOR_SIMS.map(([, n]) => n), ...mono('Acros'), ...mono('Monochrome'), 'Sepia']), initial: 'Classic Chrome' },
  { key: 'monoWarmCool', label: tr('Mono: cálido (+) / frío (−)'), range: [-18, 18, 1], only: 'mono' },
  { key: 'monoMagentaGreen', label: tr('Mono: verde (+) / magenta (−)'), range: [-18, 18, 1], only: 'mono' },
  { key: 'grain', label: tr('Grano'), options: [['Off', tr('No')], ['Weak Small', tr('Débil Pequeño')], ['Weak Large', tr('Débil Grande')], ['Strong Small', tr('Fuerte Pequeño')], ['Strong Large', tr('Fuerte Grande')]], initial: 'Off' },
  { key: 'colorChrome', label: tr('Color Chrome'), options: strength, initial: 'Off' },
  { key: 'colorChromeBlue', label: tr('Color Chrome azul'), options: strength, initial: 'Off' },
  { key: 'whiteBalance', label: tr('Balance de blancos'), options: WHITE_BALANCES, initial: 'Auto' },
  { key: 'wbRed', label: tr('Ajuste WB rojo'), range: [-9, 9, 1] },
  { key: 'wbBlue', label: tr('Ajuste WB azul'), range: [-9, 9, 1] },
  { key: 'dynamicRange', label: tr('Rango dinámico'), options: [...same(['Auto', 'DR100', 'DR200', 'DR400']), ['Prioridad Auto', tr('Prioridad Auto')], ['Prioridad Weak', tr('Prioridad Débil')], ['Prioridad Strong', tr('Prioridad Fuerte')]], initial: 'Auto' },
  { key: 'highlight', label: tr('Altas luces'), range: [-2, 4, 0.5], only: 'tone' },
  { key: 'shadow', label: tr('Sombras'), range: [-2, 4, 0.5], only: 'tone' },
  { key: 'color', label: tr('Color'), range: [-4, 4, 1], only: 'color' },
  { key: 'sharpness', label: tr('Nitidez'), range: [-4, 4, 1] },
  { key: 'noiseReduction', label: tr('Reducción de ruido'), range: [-4, 4, 1] },
  { key: 'clarity', label: tr('Claridad'), range: [-5, 5, 1] },
];
export const applies = (field, r) => ({ mono: isMono(r.simulation), color: !isMono(r.simulation), tone: !isPriority(r.dynamicRange) })[field.only] ?? true;
export const defaults = () => Object.fromEntries(FIELDS.map((f) => [f.key, f.initial ?? 0]));

/** Valida los datos de un formulario y devuelve la receta normalizada, o lanza un error. */
export function buildRecipe(input) {
  const out = {};
  for (const f of FIELDS) {
    const v = input?.[f.key];
    if (!applies(f, input)) { out[f.key] = null; continue; }
    if (f.range) {
      const [min, max, step] = f.range;
      if (typeof v !== 'number' || !(v >= min && v <= max) || !Number.isInteger(v / step)) throw new Error(tr`${f.label}: valor no válido`);
    } else if (f.key === 'whiteBalance' && /^\d+K$/.test(v)) {
      const k = parseInt(v, 10);
      if (k < 2500 || k > 10000 || k % 10) throw new Error(tr('La temperatura debe estar entre 2500 y 10000 K, de 10 en 10'));
    } else if (v === 'Kelvin' || !f.options.some(([o]) => o === v)) throw new Error(tr`${f.label}: valor no válido`);
    out[f.key] = v;
  }
  return out;
}

/** Interpreta una receta en inglés copiada de una web. Devuelve lo reconocido y las etiquetas que faltan. */
export function parseRecipeText(text) {
  const found = {};
  const lines = text.replace(/[−–—]/g, '-').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const number = (s) => { const m = s.match(/[+-]?\s*\d+(?:\.\d+)?/); return m ? Number(m[0].replace(/\s/g, '')) : undefined; };
  const level = (s) => (/weak/i.test(s) ? 'Weak' : /strong/i.test(s) ? 'Strong' : /off|none/i.test(s) ? 'Off' : undefined);
  const set = (key, v) => { if (v !== undefined && v !== null) found[key] ??= v; };
  const sim = (s) => monoSimulation(s) ?? colorSimulation(s);
  for (const line of lines) {
    const [, label, value] = line.match(/^([^:]{2,40}):\s*(.+)$/) ?? [];
    if (!label) {
      // Una línea suelta solo cuenta si es exactamente el nombre de una simulación.
      if (/^(provia|velvia|astia|classic chrome|classic neg|eterna|pro neg|acros|monochrome|sepia)[\w .+\/&()]{0,22}$/i.test(line) && !/\b(recipe|summer|film)\b/i.test(line)) set('simulation', sim(line));
    } else if (/film simulation/i.test(label)) set('simulation', sim(value));
    else if (/range priority/i.test(label)) { if (!/off/i.test(value)) set('dynamicRange', `Prioridad ${/auto/i.test(value) ? 'Auto' : level(value) ?? 'Auto'}`); }
    else if (/dynamic range/i.test(label)) set('dynamicRange', /auto/i.test(value) ? 'Auto' : value.match(/[124]00/) ? `DR${value.match(/[124]00/)[0]}` : undefined);
    else if (/highlight/i.test(label)) set('highlight', number(value));
    else if (/shadow/i.test(label)) set('shadow', number(value));
    else if (/chrome.*blue|blue.*chrome/i.test(label)) set('colorChromeBlue', level(value));
    else if (/color chrome/i.test(label)) set('colorChrome', level(value));
    else if (/^colou?r$/i.test(label)) set('color', number(value));
    else if (/sharp/i.test(label)) set('sharpness', number(value));
    else if (/noise|\bNR\b/i.test(label)) set('noiseReduction', number(value));
    else if (/clarity/i.test(label)) set('clarity', number(value));
    else if (/grain/i.test(label)) { const l = level(value); set('grain', l && l !== 'Off' ? `${l} ${/large/i.test(value) ? 'Large' : 'Small'}` : l); }
    else if (/white balance|^wb$/i.test(label)) {
      const k = value.match(/\b(\d{4,5})\s*K?\b/);
      const fluo = value.match(/fluorescent\D*([123])/i);
      set('whiteBalance', k ? `${k[1]}K` : /white priority/i.test(value) ? 'Auto (white priority)' : /ambien?ce priority|ambiance/i.test(value) ? 'Auto (ambiance priority)'
        : /auto/i.test(value) ? 'Auto' : /daylight/i.test(value) && !fluo ? 'Daylight' : /shade/i.test(value) ? 'Cloudy' : /incandescent/i.test(value) ? 'Incandescent'
          : /underwater/i.test(value) ? 'Underwater' : fluo ? ['Daylight Fluorescent', 'Day White Fluorescent', 'White Fluorescent'][fluo[1] - 1] : undefined);
    }
    // El desplazamiento puede ir en la línea de WB o en una propia ("WB Shift: R: +1 B: -5").
    if (label && /white balance|\bwb\b/i.test(label)) {
      const shift = value.replace(/\d{4,5}\s*K?/i, '').replace(/fluorescent\D*[123]/i, '');
      // "+1 Red & -5 Blue" o "R: 1 B: -5": manda lo que aparezca primero, número o nombre.
      const nameFirst = /^[^\d+-]*\b(?:red|blue|r|b)(?![a-z])/i.test(shift);
      const pairs = shift.matchAll(nameFirst ? /\b(?<name>red|blue|r|b)\s*:?\s*(?<n>[+-]?\s*\d)\b/gi : /(?<n>[+-]?\s*\d)\s*(?<name>red|blue|r|b)\b/gi);
      for (const { groups } of pairs) set(/^r/i.test(groups.name) ? 'wbRed' : 'wbBlue', Number(groups.n.replace(/\s/g, '')));
    }
  }
  const settings = { ...defaults(), ...found };
  return { settings, recognized: Object.keys(found).length, missing: FIELDS.filter((f) => !(f.key in found) && applies(f, settings)).map((f) => f.label) };
}
