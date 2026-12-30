// Cuentas del revelado en la cámara: qué ajustes se pueden pedir para una toma y qué cambia respecto a ella.
import { FIELDS, applies, isMono, isPriority } from './options.js';

const stops = (dr) => Number(/^DR(\d+)$/.exec(dr ?? '')?.[1] ?? 0);
/** Rangos dinámicos posibles: el sensor ya captó lo que captó, así que no puede ser mayor que el de la toma. */
export function ranges(shot) {
  const most = stops(shot.dynamicRange) || 100, list = [100, 200, 400].filter((n) => n <= most).map((n) => `DR${n}`);
  return list.includes(shot.dynamicRange) ? list : [shot.dynamicRange, ...list];
}
/** El rango con el que saldrá de verdad. */
export const rangeOf = (now, shot) => (ranges(shot).includes(now.dynamicRange) ? now.dynamicRange : `DR${stops(shot.dynamicRange) || 100}`);

/** Rellena lo que falte al cambiar de color a blanco y negro o de prioridad a rango normal. */
export const complete = (r) => Object.fromEntries(FIELDS.map((f) => [f.key, r[f.key] ?? f.initial ?? 0]));

/** Lo que hay que pedir a la cámara: solo lo distinto a la toma. */
export function difference(shot, now) {
  const out = {};
  for (const f of FIELDS) {
    if (/^mono/.test(f.key) || !applies(f, now) || now[f.key] === shot[f.key]) continue;
    // Lo que la toma no llevaba (color en una de blanco y negro) solo cuenta si se ha movido.
    if (shot[f.key] === null && !now[f.key]) continue;
    out[f.key] = now[f.key];
  }
  return out;
}

/** «Acros+R» es la simulación Acros con filtro rojo. */
export const splitSim = (sim) => { const [film, filter = ''] = sim.split('+'); return { film, filter }; };
export const filterable = (sim) => isMono(sim) && !/^Sepia/.test(sim);
export const hasTones = (now) => !isPriority(now.dynamicRange);

/** Exposición en tercios de paso, como la cuenta la cámara: «+1», «−⅔», «+1⅓». */
export function ev(n) {
  if (!n) return '0';
  const whole = Math.floor(Math.abs(n) / 3), part = ['', '⅓', '⅔'][Math.abs(n) % 3];
  return `${n > 0 ? '+' : '−'}${whole || ''}${part}`;
}
