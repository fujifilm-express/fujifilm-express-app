// Desenfoque, neblina, detalle y bruma por zonas, antes de la luz y el color. crates/engine/src/focus.rs hace las mismas cuentas al exportar.
// El desenfoque sube de nivel con el peso de la capa: en su borde suave desenfoca menos, como una lente, sin doble imagen.
import { smooth } from './num.js';
import { GLOW, LEVELS, beside, blursFor, blurred, delta, lifted, lifts, lumaOf } from './detail.js';
import { clearHaze } from './haze.js';
import { softened } from './tone-soft.js';

/** Aplica cada capa en el mismo búfer. `source` es la foto sin tocar, de la que salen los desenfoques que `kept` guarda; también lleva la bruma medida (`veil`).
 *  Cada capa trae su ajuste (`tone`), sus pesos (`v`; sin ellos, toda la foto), su intensidad y a qué tonos afecta. Si la app ha encontrado
 *  lo que cubre, `own` dice cuál es y con qué forma: se desenfoca sin mezclarlo con lo de fuera. */
export function applyFocus(data, channels, source, w, h, long, layers, kept = {}) {
  const px = new Uint8Array(data.buffer, data.byteOffset, data.length);
  kept.luma ??= lumaOf(source, channels);
  const get = (kind) => (kept[kind] ??= blurred(source, kind, w, h, long, channels));
  // Sin `key`, ya viene hecho del reparto en franjas, que lo cambia cuando hace falta.
  const inside = ({ name, key }, kind, v) => {
    const at = `${kind}@${name}`, had = kept[at];
    return (had && (had.key ?? key) === key ? had : (kept[at] = { key, out: blurred(source, kind, w, h, long, channels, v) })).out;
  };
  for (const { tone, v, part = 1, range, own } of layers) {
    const S = (tone.sharpen ?? 0) / 100 * 1.6, N = (tone.denoise ?? 0) / 100, C = (tone.clarity ?? 0) / 100 * 0.7, T = 3 + 9 * N;
    const need = blursFor(tone, long), A = need.includes('fine') ? get('fine') : null, B = need.includes('wide') ? get('wide') : null, L = kept.luma;
    const levels = need.filter((k) => LEVELS.includes(k)).map((k) => (own ? inside(own, k, v) : get(k))), top = (tone.blur ?? 0) / 100 * LEVELS.length, G = tone.mist ? get(GLOW) : null, M = (tone.mist ?? 0) / 100;
    const D = A && N ? kept.beside ??= beside(L, A, w, h) : null, light = lifts(tone), Z = tone.dehaze && kept.veil, any = A || B || levels.length || G;
    if (!any && !Z) continue;
    const soft = range && softened(px, channels, w, h, long, range);
    if (any) for (let n = 0, i = 0, q = 0; n < w * h; n++, i += channels, q += 3) {
      let k = v ? v[n] * part : part;
      if (k <= 0) continue;
      let r = px[i], g = px[i + 1], b = px[i + 2];
      if (soft) { k *= soft[n]; if (!k) continue; }
      if (A || B) { const d = delta(A ? L[n] - A[n] : 0, B ? L[n] - B[n] : 0, B ? B[n] : 0, S, N, C, T, D ? D[n] : 0) * k; r += d; g += d; b += d; }
      if (light) { const m = 1 + (lifted(light, B[n], Math.max(r, g, b)) - 1) * k; r *= m; g *= m; b *= m; }
      if (top) {
        const t = top * k, j = t | 0, f = t - j, a = j ? levels[j - 1] : null, z = f > 0 ? levels[j] : null;
        if (a) { r = a[q]; g = a[q + 1]; b = a[q + 2]; }
        if (z) { r += (z[q] - r) * f; g += (z[q + 1] - g) * f; b += (z[q + 2] - b) * f; }
      }
      if (G) {
        const x = G[q], y = G[q + 1], z = G[q + 2], m = M * k * (0.1 + 0.65 * smooth(((0.2126 * x + 0.7152 * y + 0.0722 * z) / 255 - 0.1) / 0.6)) / 255;
        r += (255 - r) * x * m; g += (255 - g) * y * m; b += (255 - b) * z * m;
      }
      r += 0.5; g += 0.5; b += 0.5;
      px[i] = r < 0 ? 0 : r > 255 ? 255 : r | 0; px[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0; px[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    }
    if (Z) clearHaze(px, channels, Z, tone.dehaze * part, v, soft);
  }
  return data;
}
