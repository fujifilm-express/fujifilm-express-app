// La foto a toda la pantalla en el móvil: pasar de una a otra, puntuar, su serie, sus estilos, álbumes y etiquetas.
import { $, el, src } from './dom.js';
import { plural, tr } from './i18n.js';
import { askText } from './ask.js';
import { drawSettings } from './recipe-view.js';
import { dayLabel, dayOf, formatsOf, outLabel, timeOf } from './filter.js';
import { chips } from './collection-view.js';

export function setupViewer({ api, state, load, say, guard, drawGrid, cellOf, layouts }) {
  function openViewer(i) {
    state.current = i;
    $('viewer').hidden = false;
    document.body.style.overflow = 'hidden';
    history.pushState({ viewer: true }, ''); // el gesto de «atrás» del móvil vuelve a la galería
    drawViewer();
  }
  addEventListener('popstate', async () => {
    if (layouts().editing()) {
      const top = [...document.querySelectorAll('dialog[open]')].pop();
      if (top) top.close();
      if (top || !await layouts().close()) history.pushState({ layout: true }, '');
      return;
    }
    if ($('viewer').hidden) return;
    const open = [...document.querySelectorAll('dialog[open]')].pop(); // encima del visor, «atrás» solo cierra la ventana
    if (open) { open.close(); history.pushState({ viewer: true }, ''); return; }
    const id = state.shown[state.current]?.id;
    $('viewer').hidden = true;
    document.body.style.overflow = '';
    say('');
    drawGrid();
    cellOf(id)?.scrollIntoView({ block: 'center' });
  });

  function zoom(on, x = 0.5, y = 0.5) {
    const s = $('v-stage');
    s.classList.toggle('zoom', on);
    if (on) s.scrollTo(x * s.scrollWidth - s.clientWidth / 2, y * s.scrollHeight - s.clientHeight / 2);
  }

  /** Mientras llega la foto por la wifi se ve su miniatura, nunca la anterior con el nombre de la nueva. */
  let wanted = '', ahead = [];
  function showPhoto(p) {
    const url = src(p, 'large'), img = $('v-img');
    if (wanted === url) return;
    wanted = url;
    const large = Object.assign(new Image(), { src: url });
    if (large.complete) img.src = url;
    else {
      img.src = src(p, 'thumb');
      large.decode().catch(() => {}).then(() => { if (wanted === url) img.src = url; });
    }
    ahead = [1, -1].map((n) => state.shown[state.current + n]).filter(Boolean).map((x) => Object.assign(new Image(), { src: src(x, 'large') }));
  }

  function drawViewer() {
    const p = state.shown[state.current], r = state.recipes.find((x) => x.id === p.recipe);
    if ($('viewer').dataset.id !== p.id) { zoom(false); $('viewer').dataset.id = p.id; $('v-details').scrollTop = 0; }
    showPhoto(p);
    $('v-img').alt = p.name;
    $('v-name').textContent = tr`${p.name} · ${state.current + 1} de ${state.shown.length}`;
    $('v-date').textContent = p.taken ? `${dayLabel(dayOf(p))}, ${timeOf(p)}` : tr('Sin fecha');
    $('v-out').textContent = outLabel(p);
    $('v-exif').textContent = [formatsOf(p), p.lens, p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`].filter(Boolean).join(' · ');
    $('v-warn').textContent = p.warnings.join(' · ');
    $('v-recipe').textContent = r?.name ?? tr('Sin datos de receta');
    drawSettings($('v-settings'), r?.settings);
    const mine = state.albums.filter((a) => p.albums.includes(a.id));
    chips($('v-albums'), mine.map((a) => a.name), tr('del álbum'), guard(async (name) => { await api('/api/albums/photos', { id: mine.find((a) => a.name === name).id, photos: [p.id], add: false }); await load(); }));
    $('v-album').replaceChildren(new Option(tr('Añadir a un álbum…'), ''), ...state.albums.filter((a) => !a.rule && !p.albums.includes(a.id)).map((a) => new Option(a.name, a.id)), new Option(tr('Nuevo álbum…'), 'new'));
    chips($('v-tags'), p.tags, tr('la etiqueta'), guard(async (tag) => { await api('/api/tags', { photos: [p.id], tag, add: false }); await load(); }));
    drawSeries(p);
    drawLooks(p);
    $('v-stars').replaceChildren(...[-1, 1, 2, 3, 4, 5].map((n) => {
      const on = n > 0 ? p.rating >= n : p.rating === -1;
      const b = el('button', (n < 0 ? 'no' : '') + (on ? ' on' : ''), n > 0 ? '★' : '✕');
      b.setAttribute('aria-label', n > 0 ? plural(n, tr('estrella'), tr('estrellas')) : tr('Descartar'));
      b.setAttribute('aria-pressed', on);
      b.onclick = guard(async () => {
        const rating = p.rating === n ? 0 : n;
        await api('/api/rate', { id: p.id, rating });
        p.rating = rating;
        if (state.shown[state.current] !== p || $('viewer').hidden) return;
        if (rating && $('v-advance').checked && state.shown[state.current + 1]) state.current++;
        drawViewer();
      });
      return b;
    }));
  }

  // Serie: sus tomas en una tira, para pasar de una a otra y quedarse con la mejor.
  function drawSeries(p) {
    const series = state.series.get(p.id);
    $('v-series').hidden = !series;
    if (!series) return $('v-strip').replaceChildren();
    $('v-strip').replaceChildren(...series.map((x, n) => {
      const b = el('button', x.rating < 0 ? 'rejected' : '');
      b.setAttribute('aria-label', tr`${n + 1} de ${series.length}, ${x.name}`);
      b.setAttribute('aria-pressed', x === p);
      b.append(Object.assign(el('img'), { alt: '', src: src(x, 'thumb') }));
      if (x.rating > 0) b.append(el('span', '', `${x.rating}★`));
      b.onclick = () => { state.current = state.shown.indexOf(x); drawViewer(); };
      return b;
    }));
    $('v-strip').querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  // Estilos: la foto en pequeño con cada uno. Los crea el ordenador, en la pantalla de retoque.
  let looking = '';
  async function drawLooks(p) {
    const box = $('v-looks');
    if (box.hidden) { looking = ''; return; }
    const key = p.id + state.looks.map((l) => l.id + l.mark + l.name);
    if (looking !== key) {
      looking = key;
      box.scrollLeft = 0;
      box.replaceChildren(...!state.looks.length ? [el('p', '', tr('Guarda estilos al retocar en el ordenador y aplícalos aquí.'))]
        : [{ id: 0, name: tr('Sin estilo'), mark: '', edit: {} }, ...state.looks].map((look) => {
          const b = el('button');
          b.dataset.look = look.id;
          b.append(Object.assign(el('img'), { alt: '', src: `/look?photo=${p.id}&look=${look.id}&v=${p.version}${look.mark}` }), el('span', '', look.name));
          b.onclick = guard(() => dress(p.id, look));
          return b;
        }));
    }
    if (!state.looks.length) return;
    let used = null;
    try { ({ look: used } = await api(`/api/look?photo=${p.id}`)); } catch (e) { say(e.message); }
    if (looking === key) for (const b of box.children) b.setAttribute('aria-pressed', Number(b.dataset.look) === used);
  }
  async function dress(id, look) {
    const box = $('v-looks');
    if (box.inert) return;
    box.inert = true;
    try {
      const { before } = await api('/api/edit/paste', { photos: [id], edit: look.edit });
      await load();
      say(look.id ? tr`Estilo «${look.name}»` : tr('Sin estilo'), guard(async () => {
        say('');
        await api('/api/edit', before[0]);
        await load();
        say(tr('Deshecho'));
      }));
    } finally { box.inert = false; }
  }
  /** Puntúa varias seguidas. Devuelve lo hecho, para deshacerlo, y el error si alguna no se ha podido guardar. */
  async function rateAll(changes) {
    const done = [];
    try {
      for (const [p, rating] of changes) {
        await api('/api/rate', { id: p.id, rating });
        done.push([p.id, p.rating]);
        p.rating = rating;
      }
    } catch (e) { return { done, error: e.message }; }
    return { done };
  }
  $('v-keep').onclick = async () => {
    const p = state.shown[state.current], series = state.series.get(p.id);
    const changes = series.filter((x) => x !== p && x.rating === 0).map((x) => [x, -1]);
    if (p.rating < 0) changes.push([p, 0]);
    $('v-keep').disabled = true;
    const { done, error } = await rateAll(changes);
    $('v-keep').disabled = false;
    if ($('viewer').hidden) return;
    const after = Math.max(...series.map((x) => state.shown.findIndex((y) => y.id === x.id))) + 1;
    if (!error && state.shown[state.current]?.id === p.id && state.shown[after]) state.current = after;
    drawViewer();
    const n = done.filter(([id]) => id !== p.id).length, stay = series.filter((x) => x !== p && x.rating > 0).length;
    const undo = async () => {
      say('');
      const find = (id) => state.photos.find((x) => x.id === id);
      const back = await rateAll(done.map(([id, rating]) => [find(id), rating]).filter(([x]) => x));
      if ($('viewer').hidden) return drawGrid();
      const at = state.shown.findIndex((x) => x.id === p.id);
      if (at >= 0) state.current = at;
      drawViewer();
      say(back.error ?? tr('Deshecho'));
    };
    say(error ?? `${p.name}: ${plural(n, tr('descartada'), tr('descartadas'))}${stay ? tr`, ${stay} con estrellas ${stay === 1 ? tr('se queda') : tr('se quedan')}` : ''}`, done.length ? undo : null);
  };

  function step(n) {
    if (!state.shown[state.current + n]) return say(n > 0 ? tr('Es la última foto') : tr('Es la primera foto'));
    state.current += n;
    drawViewer();
  }

  // Deslizar cambia de foto; dos toques amplían y, ampliada, el dedo la desplaza.
  let start = null, lastTap = null;
  const stage = $('v-stage');
  $('v-img').draggable = false;
  stage.onpointerdown = (e) => { start = e.isPrimary ? { x: e.clientX, y: e.clientY } : null; };
  // Sin esto, Chrome puede ignorar el primer toque después de deslizar. Ampliada, el movimiento es del navegador.
  stage.addEventListener('touchmove', (e) => { if (!stage.classList.contains('zoom')) e.preventDefault(); }, { passive: false });
  stage.onpointercancel = () => { start = null; };
  stage.onpointerup = (e) => {
    if (!start || !e.isPrimary) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    if (Math.hypot(dx, dy) < 12) {
      const near = lastTap && e.timeStamp - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
      lastTap = near ? null : { t: e.timeStamp, x: e.clientX, y: e.clientY };
      if (near) { const b = stage.getBoundingClientRect(); zoom(!stage.classList.contains('zoom'), (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height); }
    } else if (!stage.classList.contains('zoom') && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1);
  };
  $('v-close').onclick = () => history.back();
  // Info y estilos comparten sitio: abrir uno cierra el otro.
  const drawers = { 'v-info': 'v-details', 'v-style': 'v-looks' };
  for (const b of Object.keys(drawers)) $(b).onclick = () => {
    for (const [other, panel] of Object.entries(drawers)) {
      $(panel).hidden = other !== b || !$(panel).hidden;
      $(other).setAttribute('aria-expanded', !$(panel).hidden);
    }
    drawLooks(state.shown[state.current]);
  };
  $('v-advance').checked = localStorage.getItem('advance') === '1';
  $('v-advance').onchange = () => localStorage.setItem('advance', $('v-advance').checked ? '1' : '');
  $('v-album').onchange = guard(async () => {
    const p = state.shown[state.current];
    let id = $('v-album').value;
    $('v-album').value = '';
    if (id === 'new') {
      const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
      if (!name) return;
      ({ id } = await api('/api/albums', { name }));
    }
    if (!id) return;
    await api('/api/albums/photos', { id: Number(id), photos: [p.id], add: true });
    await load();
  });
  $('v-tag').onsubmit = guard(async (e) => {
    e.preventDefault();
    await api('/api/tags', { photos: [state.shown[state.current].id], tag: $('v-tag-name').value, add: true });
    $('v-tag-name').value = '';
    await load();
  });
  return { openViewer, drawViewer };
}
