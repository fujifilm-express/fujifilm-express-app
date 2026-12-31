// Histograma de lo que se ve en la pantalla de retoque.
const MOST = 40000; // píxeles que se miran como mucho

/** Cuántos píxeles RGBA hay en cada tramo de rojo, verde y azul. */
export function bins(px, count = 128) {
  const out = [0, 1, 2].map(() => new Uint32Array(count)), n = px.length / 4, step = Math.max(1, Math.floor(n / MOST)) * 4, k = count / 256;
  for (let i = 0; i < px.length; i += step) for (let c = 0; c < 3; c++) out[c][px[i + c] * k | 0]++;
  return out;
}
/** Altura que llena el dibujo. Los extremos, que suelen acumular mucho, no cuentan. */
export const top = (all) => Math.max(1, ...all.flatMap((b) => [...b.subarray(1, -1)]));

const BURNT = 252, BLACK = 3, FEW = 0.001;
const isBurnt = (px, i) => px[i] >= BURNT && px[i + 1] >= BURNT && px[i + 2] >= BURNT, isBlack = (px, i) => px[i] <= BLACK && px[i + 1] <= BLACK && px[i + 2] <= BLACK;
/** Si hay zonas sin detalle: [negras, quemadas]. Lo que queda fuera de la foto no cuenta. */
export function lost(px) {
  const step = Math.max(1, Math.floor(px.length / 4 / MOST)) * 4;
  let all = 0, black = 0, burnt = 0;
  for (let i = 0; i < px.length; i += step) if (px[i + 3]) { all++; if (isBlack(px, i)) black++; else if (isBurnt(px, i)) burnt++; }
  return [black > all * FEW, burnt > all * FEW];
}
/** Pinta de azul lo negro y de rojo lo quemado, en los mismos píxeles. */
export function markLost(px, black, burnt) {
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    if (burnt && isBurnt(px, i)) { px[i] = 255; px[i + 1] = px[i + 2] = 40; }
    else if (black && isBlack(px, i)) { px[i] = 40; px[i + 1] = 110; px[i + 2] = 255; }
  }
}

export function drawHistogram(canvas, px) {
  const all = bins(px), high = top(all), ctx = canvas.getContext('2d'), { width: w, height: h } = canvas;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  ['#7d2a2a', '#2a6a36', '#2c4788'].forEach((color, c) => {
    const b = all[c];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, h);
    // La raíz deja ver también los tonos con pocos píxeles.
    b.forEach((v, i) => ctx.lineTo(i / (b.length - 1) * w, h - Math.min(1, Math.sqrt(v / high)) * (h - 3)));
    ctx.lineTo(w, h);
    ctx.fill();
  });
}
