// Suaviza a qué tonos afecta una capa: sin esto, el borde entre algo oscuro y algo claro pasa por los tonos elegidos y sale
// un contorno. Es un filtro guiado por la luz de la foto, que no se sale de los bordes. crates/engine/src/soft.rs hace las mismas cuentas.
const SIDE = 0.0025, NEAR = 2, FLAT = 0.0025; // celda respecto al lado largo, celdas vecinas que cuentan y contraste que ya es un borde

/** Lado en píxeles de cada celda, para una foto de `long` píxeles de largo. */
export const cellOf = (long) => Math.max(1, Math.round(long * SIDE));
/** Celdas a cada lado que deciden el peso de un punto: dos medias y la vecina con la que se mezcla. */
export const REACH = 2 * NEAR + 1;

/** La media de cada celda con sus vecinas; fuera se repite la del borde. Con las cinco a la vista va mucho más rápido que con un bucle. */
export function mean(v, w, h) {
  const across = new Float64Array(v.length), out = new Float64Array(v.length), side = 2 * NEAR + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w, last = o + w - 1;
    for (let x = 0; x < w; x++) {
      const i = o + x;
      across[i] = x > 1 && x < w - 2 ? (v[i - 2] + v[i - 1] + v[i] + v[i + 1] + v[i + 2]) / side
        : (v[Math.max(o, i - 2)] + v[Math.max(o, i - 1)] + v[i] + v[Math.min(last, i + 1)] + v[Math.min(last, i + 2)]) / side;
    }
  }
  for (let y = 0; y < h; y++) {
    const at = (d) => Math.min(h - 1, Math.max(0, y + d)) * w, a = at(-2), b = at(-1), c = at(0), d = at(1), e = at(2);
    for (let x = 0; x < w; x++) out[c + x] = (across[a + x] + across[b + x] + across[c + x] + across[d + x] + across[e + x]) / side;
  }
  return out;
}
/** Entre qué celdas cae cada punto y cuánto pesa la segunda. Con enteros, para que una franja dé lo mismo que la foto entera. */
export function between(n, cell, cells) {
  const a = new Int32Array(n), b = new Int32Array(n), f = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = 2 * i + 1 - cell, j = Math.floor(t / (2 * cell));
    a[i] = Math.max(0, j); b[i] = Math.min(cells - 1, j + 1); f[i] = (t - j * 2 * cell) / (2 * cell);
  }
  return { a, b, f };
}
/** El peso de cada punto de una imagen de `w` × `h`. `table` da el de cada cuarto de tono. */
export function softened(px, channels, w, h, long, table) {
  const cell = cellOf(long), gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), out = new Float32Array(w * h);
  const [L, P, LL, LP] = Array.from({ length: 4 }, () => new Float64Array(gw * gh));
  for (let y = 0, i = 0, n = 0; y < h; y++) for (let x = 0, g = (y / cell | 0) * gw; x < w; g++) {
    for (const end = Math.min(w, x + cell); x < end; x++, i += channels) {
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2], p = table[l * 4 + 0.5 | 0];
      L[g] += l; P[g] += p; LL[g] += l * l; LP[g] += l * p;
      out[n++] = l;
    }
  }
  for (let y = 0, g = 0; y < gh; y++) for (let x = 0; x < gw; x++, g++) {
    const n = Math.min(cell, w - x * cell) * Math.min(cell, h - y * cell);
    L[g] /= n * 255; P[g] /= n; LL[g] /= n * 65025; LP[g] /= n * 255;
  }
  const [l, p, ll, lp] = [L, P, LL, LP].map((v) => mean(v, gw, gh));
  for (let g = 0; g < l.length; g++) { const a = (lp[g] - l[g] * p[g]) / (Math.max(0, ll[g] - l[g] * l[g]) + FLAT); L[g] = a; P[g] = p[g] - a * l[g]; }
  const A = mean(L, gw, gh), B = mean(P, gw, gh), X = between(w, cell, gw), Y = between(h, cell, gh), ra = new Float64Array(gw), rb = new Float64Array(gw);
  for (let y = 0, n = 0; y < h; y++) {
    const a = Y.a[y] * gw, b = Y.b[y] * gw, f = Y.f[y];
    for (let x = 0; x < gw; x++) { ra[x] = A[a + x] + (A[b + x] - A[a + x]) * f; rb[x] = B[a + x] + (B[b + x] - B[a + x]) * f; }
    for (let x = 0; x < w;) { // de una celda a la siguiente, los dos extremos no cambian
      const c = X.a[x], d = X.b[x], k = ra[c] / 255, dk = (ra[d] - ra[c]) / 255, m = rb[c], dm = rb[d] - m;
      for (; x < w && X.a[x] === c && X.b[x] === d; x++, n++) { const t = X.f[x], v = (k + dk * t) * out[n] + m + dm * t; out[n] = v < 0 ? 0 : v > 1 ? 1 : v; }
    }
  }
  return out;
}
