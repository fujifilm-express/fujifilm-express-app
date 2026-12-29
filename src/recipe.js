// Convierte los metadatos de exiftool (claves "Grupo:Etiqueta") en una receta normalizada.
import { colorSimulation, monoSimulation, isMono, isPriority } from '../public/options.js';

/** "+4 (highest)" -> 4, "Normal" -> 0, ausente -> null */
export function level(v) {
  if (v === undefined || v === null) return null;
  const m = String(v).match(/^\s*([+-]?\d+(?:\.\d+)?)/);
  if (m) return Number(m[1]);
  return /^normal/i.test(String(v)) ? 0 : null;
}

function simulation(film, saturation) {
  // En blanco y negro la cámara guarda la simulación en Saturation, no en FilmMode.
  return monoSimulation(String(saturation ?? '')) ?? (film ? colorSimulation(film) ?? String(film) : null);
}

function dynamicRange(f) {
  const priority = f('DRangePriority');
  if (priority) {
    const strength = f('DRangePriorityFixed') ?? f('DRangePriorityAuto');
    return /auto/i.test(priority) ? 'Prioridad Auto' : `Prioridad ${strength ?? 'fija'}`;
  }
  const setting = String(f('DynamicRangeSetting') ?? '');
  if (/^auto/i.test(setting)) return 'Auto';
  const pct = f('DevelopmentDynamicRange') ?? setting.match(/(\d{3})%/)?.[1];
  return pct ? `DR${pct}` : null;
}

export function parseRecipe(tags) {
  const f = (name) => tags[`FujiFilm:${name}`];
  const sim = simulation(f('FilmMode'), f('Saturation'));
  if (!sim) return null; // sin MakerNotes de Fuji (p. ej. JPEG exportado por un editor)
  const mono = isMono(sim);
  const range = dynamicRange(f);
  const tone = (v) => (isPriority(range) ? null : level(v)); // la prioridad de rango anula la curva de tono
  const shift = String(f('WhiteBalanceFineTune') ?? '').match(/Red ([+-]?\d+), Blue ([+-]?\d+)/);
  const kelvin = f('ColorTemperature');
  const rough = f('GrainEffectRoughness');
  const size = f('GrainEffectSize');
  const grain = !rough || rough === 'Off' ? 'Off' : [rough, size].filter((x) => x && x !== 'Off').join(' ');
  return {
    simulation: sim,
    dynamicRange: range,
    whiteBalance: kelvin ? `${kelvin}K` : (f('WhiteBalance') ?? null),
    wbRed: shift ? Number(shift[1]) / 20 : 0,
    wbBlue: shift ? Number(shift[2]) / 20 : 0,
    highlight: tone(f('HighlightTone')),
    shadow: tone(f('ShadowTone')),
    color: mono ? null : level(f('Saturation')),
    sharpness: level(f('Sharpness')),
    noiseReduction: level(f('NoiseReduction')),
    clarity: level(f('Clarity')),
    grain,
    colorChrome: f('ColorChromeEffect') ?? 'Off',
    colorChromeBlue: f('ColorChromeFXBlue') ?? 'Off',
    monoWarmCool: mono ? level(f('BWAdjustment')) : null,
    monoMagentaGreen: mono ? level(f('BWMagentaGreen')) : null,
  };
}

/**
 * DR200 y DR400 necesitan ISO 320 y 640. Por debajo la cámara graba un rango menor, así que la foto
 * parecería de otra receta: devuelve la firma de la receta conocida que mejor lo explica.
 */
export function intendedSignature(recipe, iso, known) {
  for (const [range, minIso] of [['DR400', 640], ['DR200', 320]]) {
    if (!/^DR[12]00$/.test(recipe.dynamicRange ?? '') || recipe.dynamicRange >= range || !iso || iso >= minIso) continue;
    const candidate = signature({ ...recipe, dynamicRange: range });
    if (known.has(candidate)) return candidate;
  }
  return signature(recipe);
}

/** Clave estable: dos fotos con los mismos ajustes comparten firma. */
export const signature = (r) => (r ? JSON.stringify(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1))) : null);

const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));
export const defaultName = (r) =>
  r.wbRed || r.wbBlue ? `${r.simulation} · R${signed(r.wbRed)} B${signed(r.wbBlue)}` : r.simulation;

const LABELS = { dynamicRange: 'rango', whiteBalance: 'WB', wbRed: 'R', wbBlue: 'B', highlight: 'altas luces', shadow: 'sombras', color: 'color',
  sharpness: 'nitidez', noiseReduction: 'ruido', clarity: 'claridad', grain: 'grano', colorChrome: 'Chrome', colorChromeBlue: 'Chrome azul',
  monoWarmCool: 'cálido/frío', monoMagentaGreen: 'magenta/verde' };

const WORDS = { Off: 'no', Weak: 'débil', Strong: 'fuerte', Small: 'pequeño', Large: 'grande' };
const spanish = (v) => v.split(' ').map((w) => WORDS[w] ?? w).join(' ');
const changed = (r, base) => Object.keys(LABELS).filter((k) => r[k] !== base[k]);

/** Misma simulación y un único ajuste distinto. */
export const almostEqual = (a, b) => a.simulation === b.simulation && changed(a, b).length === 1;

/** Resume en qué se diferencia una receta de otra: "sombras +1, grano Off". */
export const difference = (r, base) => changed(r, base)
  .map((k) => `${LABELS[k]} ${typeof r[k] === 'number' ? signed(r[k]) : spanish(r[k] ?? '–')}`).join(', ');
