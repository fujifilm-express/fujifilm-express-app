// Ajuste por color en la pantalla de retoque: se elige un color y salen sus tres controles.
import { tr } from './i18n.js';
import { COLORS, mixRail } from './color-mix.js';
import { fill } from './sliders.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });

export function setupMix({ edit, refresh, settle }) {
  let chosen = null;
  const value = (key) => edit().mix?.[key] ?? [0, 0, 0];
  const show = (v) => `${v > 0 ? '+' : ''}${v}`.replace('-', '−');
  const inputs = [tr('Tono'), tr('Saturación'), tr('Luminosidad')].map((name, i) => {
    const label = el('label', 'slider'), out = el('output', '', '0'), input = Object.assign(el('input'), { type: 'range', min: -100, max: 100, step: 1, id: `r-mix-${i}` });
    const set = (v) => {
      const all = [...value(chosen)], mix = { ...edit().mix };
      all[i] = v;
      if (all.some(Boolean)) mix[chosen] = all; else delete mix[chosen];
      if (Object.keys(mix).length) edit().mix = mix; else delete edit().mix;
      sync(); refresh();
    };
    input.oninput = () => set(Number(input.value));
    input.onchange = settle;
    label.ondblclick = () => { set(0); settle(); };
    label.append(el('span', '', name), out, input);
    $('r-mix').append(label);
    return { input, out };
  });
  const dots = COLORS.map(([key, , name, color]) => {
    const b = Object.assign(el('button'), { type: 'button', title: name, onclick: () => { chosen = chosen === key ? null : key; sync(); } });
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
  return { sync, reset: () => { chosen = null; } };
}
