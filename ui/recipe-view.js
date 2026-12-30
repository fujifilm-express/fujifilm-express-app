// Cómo se enseña y se edita una receta. Lo comparten el ordenador y el móvil.
import { tr } from './i18n.js';
import { FIELDS, applies } from './options.js';

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
export const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));
const WORDS = { Off: tr('No'), Weak: tr('Débil'), Strong: tr('Fuerte'), Small: tr('Pequeño'), Large: tr('Grande') };
const show = (v) => (v === null || v === undefined ? null : typeof v === 'number' ? signed(v) : v);
const translate = (v) => v?.split(' ').map((w) => WORDS[w] ?? w).join(' ') ?? null;

/** Ajustes en el orden del menú de calidad de imagen de la X-T4. */
export const settingRows = (s) => [[tr('Simulación'), s.simulation], [tr('Mono: cálido/frío'), show(s.monoWarmCool)], [tr('Mono: magenta/verde'), show(s.monoMagentaGreen)],
  [tr('Grano'), translate(s.grain)], [tr('Color Chrome'), translate(s.colorChrome)], [tr('Color Chrome azul'), translate(s.colorChromeBlue)],
  [tr('Balance de blancos'), s.whiteBalance], [tr('Ajuste WB'), `R${signed(s.wbRed)} B${signed(s.wbBlue)}`], [tr('Rango dinámico'), s.dynamicRange && tr(s.dynamicRange)],
  [tr('Altas luces'), show(s.highlight)], [tr('Sombras'), show(s.shadow)], [tr('Color'), show(s.color)], [tr('Nitidez'), show(s.sharpness)],
  [tr('Reducción de ruido'), show(s.noiseReduction)], [tr('Claridad'), show(s.clarity)]];

/** Rellena un <dl> con los ajustes que tiene la receta. */
export const drawSettings = (dl, s) => dl.replaceChildren(...(s ? settingRows(s) : []).filter(([, v]) => v !== null).flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)]));

export const slotName = (slot, recipes) => recipes.find((r) => r.signature === slot.signature)?.name ?? slot.name;

export function fillForm(box, settings) {
  const kelvin = /^\d+K$/.test(settings.whiteBalance);
  box.replaceChildren(...FIELDS.flatMap((f) => {
    const label = el('label', '', f.label);
    const input = el('select');
    input.name = f.key;
    if (f.options) input.append(...f.options.map(([v, text]) => new Option(text, v)));
    else for (let v = f.range[1]; v >= f.range[0]; v -= f.range[2]) input.append(new Option(signed(v), v));
    input.value = f.key === 'whiteBalance' && kelvin ? 'Kelvin' : settings[f.key] ?? 0;
    label.append(input);
    if (f.key !== 'whiteBalance') return [label];
    const temp = el('label', '', tr('Temperatura (K)'));
    const n = Object.assign(el('input'), { type: 'number', name: 'kelvin', min: 2500, max: 10000, step: 10, required: true, value: kelvin ? parseInt(settings.whiteBalance, 10) : 5500 });
    temp.append(n);
    return [label, temp];
  }));
  syncForm(box);
}

export function readForm(box) {
  const at = (key) => box.querySelector(`[name="${key}"]`).value;
  const s = Object.fromEntries(FIELDS.map((f) => [f.key, f.range ? Number(at(f.key)) : at(f.key)]));
  if (s.whiteBalance === 'Kelvin') s.whiteBalance = `${at('kelvin')}K`;
  return s;
}

/** Muestra solo los ajustes que la cámara permite con esa combinación. */
export function syncForm(box) {
  const s = readForm(box);
  const toggle = (key, on) => { const i = box.querySelector(`[name="${key}"]`); i.disabled = !on; i.parentElement.hidden = !on; };
  for (const f of FIELDS) toggle(f.key, applies(f, s));
  toggle('kelvin', /K$/.test(s.whiteBalance));
}
