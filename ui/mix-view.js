// Ajuste por color en la pantalla de retoque: se elige un color y salen sus tres controles.
import { $, button, el } from './dom.js';
import { tr } from './i18n.js';
import { COLORS, familyOf, mixRail } from './color-mix.js';
import { clamp } from './num.js';
import { fill } from './sliders.js';

const AIM = 6, PACE = 0.5; // píxeles hasta saber hacia dónde se arrastra, y cuánto cambia con cada uno

export function setupMix({ edit, refresh, settle }) {
  let chosen = null;
  const value = (key) => edit().mix?.[key] ?? [0, 0, 0];
  const show = (v) => `${v > 0 ? '+' : ''}${v}`.replace('-', '−');
  function set(i, v) {
    const all = [...value(chosen)], mix = { ...edit().mix };
    all[i] = v;
    if (all.some(Boolean)) mix[chosen] = all; else delete mix[chosen];
    if (Object.keys(mix).length) edit().mix = mix; else delete edit().mix;
    sync(); refresh();
  }
  const inputs = [tr('Tono'), tr('Saturación'), tr('Luminosidad')].map((name, i) => {
    const label = el('label', 'slider'), out = el('output', '', '0'), input = Object.assign(el('input'), { type: 'range', min: -100, max: 100, step: 1, id: `r-mix-${i}` });
    input.oninput = () => set(i, Number(input.value));
    input.onchange = settle;
    label.ondblclick = () => { set(i, 0); settle(); };
    label.append(el('span', '', name), out, input);
    $('r-mix').append(label);
    return { input, out };
  });
  const dots = COLORS.map(([key, , name, color]) => {
    const b = button('', '', () => { chosen = chosen === key ? null : key; sync(); }, { title: name });
    b.setAttribute('aria-label', name);
    b.style.setProperty('--dot', color);
    $('r-dots').append(b);
    return [key, b];
  });
  function sync() {
    for (const [key, b] of dots) { b.setAttribute('aria-pressed', key === chosen); b.classList.toggle('on', !!edit()?.mix?.[key]); }
    $('r-mix').hidden = !chosen;
    if (!chosen) return;
    const now = value(chosen);
    now.forEach((v, i) => { fill(inputs[i].input, v); inputs[i].out.textContent = show(v); inputs[i].input.style.setProperty('--rail', mixRail(chosen, now, i)); });
  }
  /** Elige el color de un punto de la foto. Devuelve lo que hacer al arrastrar desde ahí: a los lados, saturación; arriba y abajo, luz. Null si es gris. */
  function take(rgb) {
    const key = familyOf(rgb);
    if (!key) return null;
    chosen = key; sync();
    const start = value(key);
    let way = 0;
    return (dx, dy) => {
      if (!way && Math.hypot(dx, dy) > AIM) way = Math.abs(dx) > Math.abs(dy) ? 1 : 2;
      if (way) set(way, clamp(Math.round(start[way] + (way === 1 ? dx : -dy) * PACE), -100, 100));
    };
  }
  return { sync, take, reset: () => { chosen = null; } };
}
