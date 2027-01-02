// Ajuste automático de la luz y cuentagotas de blancos. Solo mueven los controles: lo que hacen se ve y se puede corregir.
import { clamp, smooth } from './num.js';
import { toneTables } from './develop.js';
import { lumaOf } from './detail.js';

const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Propone una luz para los píxeles RGBA de la foto entera, sin retocar. Se queda corta a propósito: la cámara ya ha hecho su parte. `raw`: se parte del RAF, donde Sombras tiene más fuerza. */
export function autoLight(px, raw = false) {
  const L = lumaOf(px, 4).sort(), at = (q) => L[Math.min(L.length - 1, Math.floor(q * L.length))] / 255, out = {};
  const put = (k, v, step = 1) => { const r = Number((Math.round(v / step) * step).toFixed(2)); if (r) out[k] = r; };
  // Con sol y sombra a la vez, subir toda la foto quema lo claro: se levantan las sombras, que dejan lo demás en su sitio.
  const want = Math.log2(linear(0.45) / linear(Math.max(at(0.5), 0.04))), split = want > 0 ? smooth((at(0.97) - 0.82) / 0.12) : 0;
  put('exposure', clamp(want * (0.35 - 0.25 * split), -0.5, 0.7), 0.05);
  const table = toneTables(out)[1], now = (q) => table[Math.round(at(q) * 255)] / 255;
  // Lo que ya viene casi blanco se recoge, aunque la exposición baje; si no, se estira hasta el blanco.
  const hot = Math.max(at(0.97), now(0.97));
  if (hot > 0.93) put('highlights', -clamp((hot - 0.93) * 600, 0, 45));
  else put('whites', clamp((0.97 - now(0.995)) * 400, 0, 40));
  put('shadows', clamp((0.12 - now(0.1)) * 300 + clamp(want, 0, 1.5) * 20 * split, 0, 60) * (raw ? 0.6 : 1));
  put('blacks', -clamp((now(0.005) - 0.03) * 400, 0, 40));
  return out;
}
/** Temperatura y matiz que dejan gris un color de la foto sin retocar. Null si es demasiado oscuro o está quemado. */
export function neutral([r, g, b]) {
  if (Math.min(r, g, b) < 8 || Math.max(r, g, b) > 250) return null;
  const [x, y, z] = [r, g, b].map((v) => linear(v / 255)), whole = (v) => Math.round(clamp(v * 100, -100, 100)) || 0;
  return { temperature: whole(Math.log2(z / x) / 0.7), tint: whole(Math.log2(y / Math.sqrt(x * z)) / 0.25) };
}
