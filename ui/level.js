// Nivelar sola la foto: busca las líneas largas casi horizontales o casi verticales (el mar, un edificio) y dice cuánto se desvían.

/** El lado largo de la copia en la que se busca. */
export const SIDE = 720;
/** Hasta dónde se busca y el paso, en grados; lo que puede desviarse el borde de un punto de la línea a la que se suma. */
const MOST = 12, STEP = 0.1, NEAR = 1.5, RAD = Math.PI / 180;
/** El borde más flojo que cuenta y el que ya cuenta del todo. */
const WEAK = 24, FULL = 80;
/** Cuánto ha de medir la línea más larga para fiarse, en partes de la foto, y cuánto las demás, en partes de ella: la de arriba que la sustituye y la que la contradice. */
const LONG = 0.4, ABOVE = 0.55, RIVAL = 0.8, GAP = 12, APART = 1.5;

/** Los puntos con un borde casi horizontal (o vertical, con `upright`): su sitio desde el centro, lo que se desvían en grados y su fuerza. */
function edges(luma, w, h, upright) {
  const x = [], y = [], tilt = [], force = [];
  for (let v = 1; v < h - 1; v++) for (let u = 1, i = v * w + 1; u < w - 1; u++, i++) {
    const a = luma[i - w - 1], b = luma[i - w + 1], c = luma[i + w - 1], d = luma[i + w + 1];
    const gx = b + 2 * luma[i + 1] + d - a - 2 * luma[i - 1] - c, gy = c + 2 * luma[i + w] + d - a - 2 * luma[i - w] - b, f = Math.hypot(gx, gy);
    if (f < WEAK || Math.abs(gx) > Math.abs(gy) !== upright) continue;
    const t = (upright ? Math.atan(gy / gx) : Math.atan(-gx / gy)) / RAD;
    if (Math.abs(t) > MOST + NEAR) continue;
    x.push(u - w / 2); y.push(v - h / 2); tilt.push(t); force.push(Math.min(f, FULL) / FULL);
  }
  return { x, y, tilt, force };
}
/** Las líneas largas: su ángulo, su distancia al centro y lo que miden, en partes de la foto. Cada una sale varias veces, con ángulos parecidos. */
function lines(luma, w, h, upright) {
  const { x, y, tilt, force } = edges(luma, w, h, upright), reach = Math.ceil(Math.hypot(w, h) / 2) + 2, bins = new Float32Array(2 * reach + 1), side = upright ? h : w, found = [];
  for (let n = Math.round(-MOST / STEP); n <= MOST / STEP; n++) {
    const angle = n * STEP, c = Math.cos(angle * RAD), s = Math.sin(angle * RAD);
    bins.fill(0);
    for (let i = 0; i < x.length; i++) if (Math.abs(tilt[i] - angle) < NEAR) bins[Math.round(upright ? x[i] * c + y[i] * s : y[i] * c - x[i] * s) + reach] += force[i];
    bins.forEach((v, i) => { if (v > side * LONG * ABOVE) found.push({ angle, at: i - reach, size: v / side }); });
  }
  return found;
}
const longest = (list) => list.reduce((a, b) => (b.size > (a?.size ?? 0) ? b : a), null);
/** Cuántos grados está girada la foto hacia la derecha, o nulo si no hay una línea clara por la que guiarse. */
export function leaning(luma, w, h) {
  const flat = lines(luma, w, h, false), tall = lines(luma, w, h, true), one = longest(flat), two = longest(tall), level = (one?.size ?? 0) >= (two?.size ?? 0), all = level ? flat : tall;
  let best = level ? one : two;
  if (!best || best.size < LONG || all.some((l) => l.size > best.size * RIVAL && Math.abs(l.angle - best.angle) > APART)) return null;
  if (level) {
    // El horizonte es lo más lejano: queda por encima de la orilla o del camino, que se inclinan con la perspectiva aunque se vean más largos.
    const above = flat.filter((l) => l.size > best.size * ABOVE && l.at < best.at - GAP), top = Math.min(...above.map((l) => l.at));
    best = longest(above.filter((l) => l.at <= top + GAP)) ?? best;
  }
  return Math.round(best.angle * 10) / 10 || 0;
}
