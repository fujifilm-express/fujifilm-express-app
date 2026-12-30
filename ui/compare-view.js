// Comparar las fotos de una serie, una al lado de otra y ampliadas en el mismo punto.
import { tr } from './i18n.js';
import { setupZoom } from './loupe-zoom.js';
import { iconButton } from './icons.js';

const MOST = 6; // ampliadas, cada una son unos 13 MP en memoria

/** Columnas con las que fotos de estas proporciones ocupan más, en total, en un hueco de `w` × `h`. */
export function columns(ratios, w, h) {
  let best = 1, most = 0;
  for (let c = 1; c <= ratios.length; c++) {
    const cw = w / c, ch = h / Math.ceil(ratios.length / c);
    const area = ratios.reduce((sum, r) => { const width = Math.min(cw, ch * r); return sum + (width * width) / r; }, 0);
    if (area > most * 1.001) { best = c; most = area; }
  }
  return best;
}

/** `rate(foto, puntuación)`, `keep(foto)` y `undo()` guardan; `closed(foto)` recibe la que estaba elegida. */
export function setupCompare({ src, stars, rate, keep, undo, closed }) {
  const $ = (id) => document.getElementById(id), box = $('compare'), grid = $('vs-grid');
  let photos = [], rejected = new Set(), active = null, cells = new Map(), settled = false, view = { on: false, at: [0.5, 0.5] };

  // Las descartadas salen de la comparación; deshacer las devuelve. `rejected` son las que ya lo estaban y se miran igual.
  const left = () => photos.filter((p) => p.rating >= 0 || rejected.has(p));
  const others = (cell) => [...cells.values()].filter((c) => c !== cell);

  function cell(p) {
    const root = document.createElement('div'), stage = document.createElement('div'), img = document.createElement('img'), foot = document.createElement('div');
    const name = document.createElement('span'), mark = document.createElement('span'), best = document.createElement('button');
    root.className = 'vs-cell'; stage.className = 'stage'; img.className = 'zoomable'; foot.className = 'vs-foot'; mark.className = 'stars';
    root.dataset.id = p.id; img.alt = name.textContent = p.name;
    best.type = 'button'; best.className = 'keep'; best.textContent = tr('Quedarme con esta'); best.title = tr('Descarta las demás sin estrellas (Q)');
    best.onclick = () => keep(p);
    foot.append(name, mark, best, iconButton('close', tr('Descartar (X)'), () => reject(p)));
    stage.append(img); root.append(stage, foot);
    root.onpointerdown = () => choose(p);
    const me = { root, mark, ratio: 1.5 };
    me.zoom = setupZoom(stage, img, {
      toggled(on, at) { view = { on, at }; for (const c of others(me)) c.zoom.follow(on, at); },
      moved(by, alone) { if (!alone) for (const c of others(me)) c.zoom.nudge(by); view.at = me.zoom.at; },
    });
    img.addEventListener('load', () => { me.ratio = img.naturalWidth / img.naturalHeight; arrange(); });
    me.zoom.show({ large: src(p, 'large'), full: src(p, 'full') });
    if (view.on) me.zoom.follow(true, view.at);
    return me;
  }
  const arrange = () => { grid.style.setProperty('--columns', columns([...cells.values()].map((c) => c.ratio), grid.clientWidth, grid.clientHeight)); };
  function choose(p) {
    active = p;
    for (const [q, c] of cells) c.root.classList.toggle('active', q === p);
  }
  function draw() {
    if (!box.open) return;
    const all = left(), seen = all.slice(0, MOST);
    if (all.length < 2) return box.close();
    for (const [p, c] of cells) if (!seen.includes(p)) { c.root.remove(); cells.delete(p); }
    seen.forEach((p, i) => {
      if (!cells.has(p)) cells.set(p, cell(p));
      const c = cells.get(p);
      c.mark.textContent = stars(p.rating);
      if (grid.children[i] !== c.root) grid.insertBefore(c.root, grid.children[i] ?? null);
    });
    $('vs-count').textContent = all.length > seen.length ? tr`${seen.length} de ${all.length} fotos` : tr`${all.length} fotos`;
    choose(seen.includes(active) ? active : seen[0]);
    arrange();
  }
  function reject(p) {
    const seen = left(), i = seen.indexOf(p);
    rejected.delete(p);
    if (active === p) active = seen[i + 1] ?? seen[i - 1];
    rate(p, -1);
  }
  new ResizeObserver(arrange).observe(grid);
  $('vs-close').onclick = () => box.close();
  box.onclose = () => {
    const p = left().includes(active) ? active : left()[0] ?? active;
    grid.replaceChildren();
    cells = new Map();
    if (!settled) closed(p);
  };
  addEventListener('keydown', (e) => {
    if (!box.open || e.altKey) return;
    const key = e.key.toLowerCase(), all = [...cells.keys()], move = { arrowleft: -1, arrowright: 1 }[key];
    if (e.ctrlKey || e.metaKey) { if (key !== 'z' || e.shiftKey) return; undo(); }
    else if (move) choose(all[all.indexOf(active) + move] ?? active);
    else if (/^[0-5]$/.test(key)) rate(active, Number(key));
    else if (key === 'x') reject(active);
    else if (key === 'q') keep(active);
    else if (key === 'z') cells.get(active).zoom.toggle();
    else if (key === 'escape' && view.on) cells.get(active).zoom.toggle();
    else return;
    e.preventDefault();
  });
  return {
    open(series, p) {
      photos = series; active = p; settled = false; view = { on: false, at: [0.5, 0.5] };
      rejected = new Set(series.filter((x) => x.rating >= 0).length < 2 ? series.filter((x) => x.rating < 0) : []);
      $('vs-message').textContent = '';
      box.showModal();
      draw();
    },
    draw,
    /** Cierra sin elegir foto: quien llama ya sabe a cuál ir. */
    close() { settled = true; box.close(); },
    say: (t) => { $('vs-message').textContent = t; },
    get isOpen() { return box.open; },
  };
}
