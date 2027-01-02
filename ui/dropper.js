// Lo que se toma de la foto pulsándola al retocar: lo que debe quedar gris, los tonos de una capa o un color.
import { $, follow } from './dom.js';
import { tr } from './i18n.js';
import { applyMasks } from './masks.js';
import { applyTone } from './develop.js';
import { neutral } from './auto-light.js';
import { around as toneSpan } from './tone-range.js';

/** `rest` es el retoque que le falta a `base`; `situated`, cómo está puesta la foto en la pantalla. */
export function setupDropper({ masks, mix, edit, view, base, situated, camera, rest, maps, refresh, sync, settle }) {
  let dropping = false;
  /** `on` es lo que se toma de la foto: `white`, el blanco; `tone`, los tonos de la capa; `mix`, un color, y sigue en la mano. */
  function pick(on) {
    dropping = on;
    $('r-pick').setAttribute('aria-pressed', on === 'white'); $('r-tone-pick').setAttribute('aria-pressed', on === 'tone'); $('r-mix-pick').setAttribute('aria-pressed', on === 'mix');
    $('r-stage').classList.toggle('pick', !!on);
    if (edit()?.raw) refresh();
  }
  $('r-tone-pick').onclick = () => { masks.rest(); pick(dropping !== 'tone' && 'tone'); };
  /** Los píxeles de la foto alrededor de un punto de la pantalla, antes de retocar. */
  function around(e, r, photo = base()) {
    const b = $('r-fit').getBoundingClientRect(), [x, y] = view().toBase((e.clientX - b.left) / b.width * view().w, (e.clientY - b.top) / b.height * view().h);
    return photo.getContext('2d').getImageData(Math.round(x) - r, Math.round(y) - r, 2 * r + 1, 2 * r + 1).data;
  }
  /** El color medio (0–255) de un punto cuando le toca a lo que se ajusta: con el retoque de la foto y las capas de debajo. */
  function colorAt(e) {
    const r = 3, d = around(e, r), b = $('r-fit').getBoundingClientRect(), [size, degrees, own, crop] = situated(), n = 2 * r + 1;
    const x = Math.round(crop.x + (e.clientX - b.left) / b.width * crop.w) - r, y = Math.round(crop.y + (e.clientY - b.top) / b.height * crop.h) - r;
    const layer = masks.current(), left = rest();
    applyTone(d, 4, layer ? left : { ...left, mix: undefined });
    if (layer) applyMasks(d, size, degrees, own, { x, y, w: n, h: n }, left.masks.slice(0, edit().masks.indexOf(layer)), null, maps());
    return mean(d);
  }
  const mean = (d) => {
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { n++; for (let c = 0; c < 3; c++) sum[c] += d[i + c]; }
    return n ? sum.map((v) => v / n) : null;
  };
  const lightAt = (e) => { const c = colorAt(e); return c && 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  /** Elige el color que se pulsa y, al arrastrar, lo ajusta. */
  function takeColor(down) {
    const color = colorAt(down), pull = color && mix.take(color);
    $('r-status').textContent = pull ? '' : tr('Ahí no hay color: prueba en otro sitio.');
    if (pull) follow((e) => pull(e.clientX - down.clientX, e.clientY - down.clientY), () => settle());
  }
  /** Toma los tonos por donde pasa el puntero, hasta soltar. */
  function takeTones(down) {
    let dark = 255, light = 0;
    const take = (e) => {
      const l = masks.current() && document.elementsFromPoint(e.clientX, e.clientY).includes($('r-fit')) ? lightAt(e) : null;
      if (l === null) return;
      dark = Math.min(dark, l); light = Math.max(light, l);
      masks.tones.put(toneSpan(dark, light));
    };
    take(down);
    follow(take, () => { pick(false); settle(); });
  }
  addEventListener('pointerdown', (e) => {
    if (!dropping || !$('r-stage').contains(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    if (!view() || !$('r-fit').contains(e.target)) return;
    if (dropping === 'tone') { takeTones(e); return; }
    if (dropping === 'mix') { takeColor(e); return; }
    const color = mean(around(e, 4, camera().find((c) => c.width === base().width))), found = color && neutral(color);
    $('r-status').textContent = found ? '' : tr('Prueba en un sitio menos claro y menos oscuro.');
    if (!found) return;
    for (const k in found) if (found[k]) edit()[k] = found[k]; else delete edit()[k];
    pick(false); sync(); settle();
  }, true);
  return { pick, now: () => dropping };
}
