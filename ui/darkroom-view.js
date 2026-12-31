// Revelar un RAF en la cámara, por USB, con otros ajustes. El color lo pone ella; aquí se elige, se compara y se guarda.
import { $, make } from './dom.js';
import { askText } from './ask.js';
import { setupBeforeAfter, visible } from './before-after.js';
import { locale, tr } from './i18n.js';
import { complete, difference, ev, filterable, hasTones, rangeOf, ranges, splitSim } from './darkroom-recipe.js';
import { offered } from './recipe-groups.js';
import { setupZoom } from './loupe-zoom.js';
import { FIELDS, WHITE_BALANCES, applies, isMono } from './options.js';
import { fill, setupTyping } from './sliders.js';
const field = (key) => FIELDS.find((f) => f.key === key);
const FILMS = [...new Set(field('simulation').options.map(([v]) => splitSim(v).film))];
const GROUPS = {
  light: ['exposure', 'dynamicRange', 'highlight', 'shadow'],
  color: ['whiteBalance', 'kelvin', 'wbRed', 'wbBlue', 'color', 'colorChrome', 'colorChromeBlue'],
  detail: ['sharpness', 'clarity', 'noiseReduction', 'grain'],
};
/** Nombres cortos: cada ajuste cabe en una línea y el entero sale al pasar el puntero. */
const SHORT = { dynamicRange: 'DR', colorChrome: 'Chrome', whiteBalance: 'WB', wbRed: tr('WB rojo'), wbBlue: tr('WB azul'), colorChromeBlue: tr('Chrome azul'), noiseReduction: tr('Reducir ruido') };
const PAUSE = 350, KEEP = 24; // espera tras mover un control, en ms, y versiones que se conservan
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString(locale)}`;

/** `folder()` es la carpeta de exportación; `saved(id)`, con cada JPEG guardado, da lo que hay que hacer al salir, y `keep` guarda una receta con nombre. */
export function setupDarkroom({ api, state, src, folder, saved, keep }) {
  // `ready` es si la cámara tiene la foto; `shot`, los ajustes de la toma, que se conservan aunque la suelte.
  let photo = null, ready = false, shot = null, exposes = false, now = null, exposure = 0, recipe = null, kelvin = false;
  let leave = null; // lo que hacer al salir si se ha guardado algo
  let busy = false, waiting = null, before = false, last = null, looks = []; // lo ya revelado, para volver a ello sin esperar
  let spot = null; // dónde está la foto ampliada
  const zoom = setupZoom($('dk-stage'), $('dk-image'), { placed: (at) => { spot = at; compare(); } });
  const versus = setupBeforeAfter({
    box: $('dk-fit'), button: $('dk-before'), old: $('dk-old'),
    free: () => !before && !!last, whole: (on) => { before = on; draw(); }, refresh: () => compare(),
  });
  /** Pone la línea justo encima de la foto, también ampliada. */
  function compare() {
    const img = $('dk-image'), stage = $('dk-stage');
    if (!photo || !img.naturalWidth) return versus?.show();
    const v = visible({ w: stage.clientWidth, h: stage.clientHeight }, img.naturalWidth / img.naturalHeight, parseFloat(getComputedStyle(img).paddingLeft), spot);
    const put = (n, r) => Object.assign(n.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    put($('dk-fit'), v); put($('dk-old').firstElementChild, v.photo);
    const url = spot ? original().full : original().large;
    versus.draw(url, () => {
      // La ampliada tarda: mientras llega se sigue viendo la normal.
      const old = $('dk-old').firstElementChild, next = new Image();
      wanted = next.src = url;
      if (!old.src) old.src = original().large;
      next.decode().then(() => { if (photo && wanted === url) old.src = url; }, () => {});
    });
  }
  let wanted = '';
  $('dk-image').addEventListener('load', () => compare());
  const say = (text, warn = '') => { $('dk-status').textContent = text; $('dk-note').textContent = warn; };
  const sentence = (notes) => { const s = notes.join('; '); return s && `${s[0].toUpperCase()}${s.slice(1)}.`; };

  /** Lo que se pide a la cámara. Con una receta va entera; si no, solo lo que cambia respecto a la toma. */
  const choice = () => ({ ...(recipe ? { settings: now } : { adjust: difference(shot, now) }), ...(exposure && { exposure }) });
  const key = () => JSON.stringify(choice());
  const plain = () => !recipe && !exposure && !Object.keys(difference(shot, now)).length;
  const done = () => (now ? looks.find((l) => l.key === key()) : null);
  function title() {
    const from = recipe ? complete(recipe.settings) : shot, changed = difference(from, now);
    const parts = Object.entries(changed).filter(([k]) => k !== 'simulation').map(([k, v]) => {
      const f = field(k);
      return k === 'dynamicRange' || /^\d+K$/.test(v) ? v : `${f.label} ${f.range ? signed(v) : f.options.find(([o]) => o === v)?.[1] ?? v}`;
    });
    if (exposure) parts.unshift(`${ev(exposure)} EV`);
    return { name: recipe && !changed.simulation ? recipe.name : now.simulation, more: parts.slice(0, 3).join(' · ') + (parts.length > 3 ? '…' : '') };
  }

  // --- Controles ---
  const controls = {};
  const touch = () => { draw(); clearTimeout(waiting); waiting = setTimeout(develop, PAUSE); };
  const slider = (id, label, [min, max, step], read, write, show) => {
    const input = make('input', { type: 'range', min, max, step, id: `dk-${id}` }), out = make('output');
    const row = make('label', { className: 'slider', title: label }, make('span', { textContent: SHORT[id] ?? label }), out, input);
    const paint = () => { fill(input, read()); out.textContent = show(read()); };
    // Mientras se arrastra solo cambia el número: se revela al soltar.
    input.oninput = () => { write(Number(input.value)); paint(); };
    input.onchange = touch;
    row.ondblclick = () => { write(id === 'exposure' ? 0 : complete(shot)[id] ?? 0); touch(); };
    return { row, paint };
  };
  const choose = (id, label, options, read, write) => {
    const box = make('div', { className: 'switch' }), row = make('div', { className: 'pickone', title: label }, make('span', { textContent: SHORT[id] ?? label }), box);
    box.setAttribute('role', 'group'); box.setAttribute('aria-label', label); box.id = `dk-${id}`;
    const paint = () => box.replaceChildren(...options().map(([v, text]) => {
      const b = make('button', { type: 'button', value: v, textContent: text, onclick: () => { write(v); touch(); } });
      b.setAttribute('aria-pressed', String(read() === v));
      return b;
    }));
    return { row, paint };
  };
  const list = (id, label, options, read, write) => {
    const input = make('select', { id: `dk-${id}`, onchange: () => { write(input.value); touch(); } });
    return { row: make('label', { className: 'pickone', title: label }, make('span', { textContent: SHORT[id] ?? label }), input), paint: () => { input.replaceChildren(...options().map(([v, text]) => new Option(text, v))); input.value = read(); } };
  };
  const whites = () => [['shot', tr('Como la toma')], ...WHITE_BALANCES.filter(([v]) => v !== shot.whiteBalance)];
  for (const [group, keys] of Object.entries(GROUPS)) for (const k of keys) {
    const f = field(k), read = () => now[k], write = (v) => { now[k] = v; };
    controls[k] = k === 'exposure' ? slider(k, tr('Exposición'), [-3, 9, 1], () => exposure, (v) => { exposure = v; }, ev)
      : k === 'kelvin' ? slider(k, tr('Temperatura'), [2500, 10000, 100], () => parseInt(now.whiteBalance, 10) || 5500, (v) => { now.whiteBalance = `${v}K`; }, String)
      : k === 'dynamicRange' ? choose(k, f.label, () => ranges(shot).map((v) => [v, (f.options.find(([o]) => o === v)?.[1] ?? v).replace(/^DR/, '')]), () => rangeOf(now, shot), write)
      : k === 'whiteBalance' ? list(k, f.label, whites, () => (kelvin ? 'Kelvin' : now.whiteBalance === shot.whiteBalance ? 'shot' : now.whiteBalance), (v) => {
        kelvin = v === 'Kelvin';
        now.whiteBalance = kelvin ? `${parseInt(shot.whiteBalance, 10) || 5500}K` : v === 'shot' ? shot.whiteBalance : v;
      })
      : k === 'grain' ? list(k, f.label, () => f.options, read, write)
      : f.range ? slider(k, f.label, f.range, read, write, signed) : choose(k, f.label, () => f.options, read, write);
    $(`dk-${group}`).append(controls[k].row);
  }
  const shows = (k) => (k === 'exposure' ? exposes : k === 'kelvin' ? kelvin : ['highlight', 'shadow'].includes(k) ? hasTones({ dynamicRange: rangeOf(now, shot) })
    : ['colorChrome', 'colorChromeBlue'].includes(k) ? !isMono(now.simulation) : applies(field(k), now));

  const layer = (text, on, onclick, extra = '') => {
    const pick = make('button', { type: 'button', className: 'pick', onclick }, make('span', { textContent: text }));
    if (extra) pick.append(make('small', { textContent: extra }));
    pick.setAttribute('aria-pressed', String(on));
    return make('div', { className: `layer look${on ? ' on' : ''}` }, pick);
  };
  function use(settings, from = null) {
    recipe = from;
    now = complete(settings);
    kelvin = /^\d+K$/.test(now.whiteBalance) && now.whiteBalance !== shot.whiteBalance;
    touch();
  }
  function drawLists() {
    const { film, filter } = splitSim(now?.simulation ?? '');
    $('dk-sims').replaceChildren(...FILMS.map((s) => layer(s, s === film, () => { now.simulation = s; touch(); }, shot && splitSim(shot.simulation).film === s ? tr('toma') : '')));
    $('dk-filter').hidden = !now || !filterable(now.simulation);
    for (const b of $('dk-filter').children) b.setAttribute('aria-pressed', String(b.value === filter));
    const known = offered(state.families, state.slots);
    $('dk-recipes').replaceChildren(...known.map(({ slot, recipe: r }) => {
      const row = layer(r.name, recipe?.id === r.id, () => use(r.settings, r));
      if (slot) row.firstChild.prepend(make('small', { className: 'slot', textContent: `C${slot}` }));
      return row;
    }));
    if (!known.length) $('dk-recipes').append(make('p', { className: 'none', textContent: tr('Aquí salen tus recetas con nombre') }));
  }

  // --- Lo que se ve ---
  const original = () => ({ large: src(photo, 'base'), full: src(photo, 'untouched') });
  function draw() {
    if (!photo) return;
    const look = done();
    // Hasta que llega lo nuevo se sigue viendo lo último, nítido y sin velos.
    if (look || !now || plain()) last = look ?? null;
    const seen = before ? null : last;
    zoom.show(seen ? { large: seen.url, full: seen.url } : original());
    compare();
    $('dk-tag').textContent = seen ? [seen.name, seen.more].filter(Boolean).join(' · ') : shot ? tr`Original: ${shot.simulation}` : tr('Original');
    $('darkroom').classList.toggle('working', busy);
    $('dk-start').hidden = ready || busy;
    for (const id of ['dk-left', 'dk-right']) $(id).inert = !ready;
    for (const id of ['dk-before', 'dk-save', 'dk-reset', 'dk-keep']) $(id).disabled = !shot || plain();
    $('dk-save').disabled ||= busy || !ready || !look;
    drawLists();
    const changed = now ? difference(shot, now) : {}; // lo que ya no es como en la toma, en claro
    if (now) for (const [k, c] of Object.entries(controls)) { c.row.hidden = !shows(k); c.row.classList.toggle('changed', k === 'exposure' ? !!exposure : (k === 'kelvin' ? 'whiteBalance' : k) in changed); if (!c.row.hidden) c.paint(); }
    $('dk-no-exposure').hidden = !shot || exposes;
    $('dk-strip').hidden = !looks.length;
    const tile = (url, name, more, on, onclick) => {
      const b = make('button', { type: 'button', title: [name, more].filter(Boolean).join(' · '), onclick }, make('img', { src: url, alt: '' }), make('span', { textContent: name }), make('small', { textContent: more ?? '' }));
      if (on) b.setAttribute('aria-current', 'true');
      return b;
    };
    $('dk-strip').replaceChildren(tile(src(photo, 'thumb'), tr('Original'), shot?.simulation, !!shot && plain(), reset), ...looks.map((l) => tile(l.url, l.name, l.more, l === look, () => {
      ({ recipe, exposure, kelvin } = l); now = { ...l.now };
      clearTimeout(waiting); say('', l.notes); draw();
    })));
  }
  function reset() { if (!shot) return; exposure = 0; use(shot); }
  const forget = () => { for (const l of looks) URL.revokeObjectURL(l.url); looks = []; last = null; };

  /** Tras un fallo: si la app ha soltado la cámara, hay que volver a enviar la foto. */
  const fail = async (e) => {
    const mine = photo;
    say('', e.message);
    const { report, loaded } = await api('/api/darkroom/report').catch(() => ({ report: '', loaded: false }));
    if (photo !== mine) return;
    ready = loaded;
    $('dk-why').textContent = loaded ? '' : e.message;
    if (!loaded) $('dk-note').textContent = '';
    $('dk-report').hidden = !report || loaded;
    $('dk-report').onclick = async () => { await navigator.clipboard.writeText(report); $('dk-why').textContent = tr('Informe copiado'); };
  };
  async function send() {
    const mine = photo;
    busy = true; ready = false;
    $('dk-report').hidden = true;
    say(tr('Enviando el RAF a la cámara…'));
    draw();
    try {
      const r = await api('/api/darkroom/load', { id: mine.id });
      if (photo !== mine) return;
      shot = r.settings; exposes = r.exposure; ready = true;
      // Tras un tropiezo se conserva lo que se estaba probando.
      if (!now) { now = complete(shot); kelvin = false; }
      say('');
    } catch (e) {
      if (photo === mine) await fail(e);
    } finally { if (photo === mine) { busy = false; draw(); develop(); } }
  }

  /** Revela lo elegido. Si cambia mientras tanto, después se hace solo lo último. */
  async function develop() {
    if (busy) return;
    const mine = photo;
    while (photo === mine && ready && !plain() && !done()) {
      const job = { key: key(), ask: choice(), ...title(), now: { ...now }, recipe, exposure, kelvin };
      busy = true;
      say(tr`Revelando en ${job.name}…`);
      draw();
      try {
        const { notes } = await api('/api/darkroom/render', { id: mine.id, ...job.ask });
        const url = URL.createObjectURL(await (await fetch('/darkroom')).blob());
        await Object.assign(new Image(), { src: url }).decode().catch(() => {}); // así no parpadea al cambiar
        if (photo !== mine) { URL.revokeObjectURL(url); return; }
        looks.push({ ...job, url, notes: sentence(notes) });
        if (looks.length > KEEP) URL.revokeObjectURL(looks.shift().url);
        say('', sentence(notes));
      } catch (e) {
        if (photo !== mine) return;
        await fail(e);
        break;
      }
    }
    if (photo === mine) { busy = false; draw(); if (last && last === looks.at(-1)) $('dk-strip').scrollLeft = $('dk-strip').scrollWidth; }
  }

  $('dk-filter').append(...[['', tr('Sin filtro')], ['Ye', tr('Amarillo')], ['R', tr('Rojo')], ['G', tr('Verde')]].map(([value, textContent]) => make('button', { type: 'button', value, textContent })));
  for (const b of $('dk-filter').children) b.onclick = () => { now.simulation = splitSim(now.simulation).film + (b.value && `+${b.value}`); touch(); };
  $('darkroom').addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'y' || e.ctrlKey || e.metaKey || e.altKey || $('dk-before').disabled || e.target.matches('input:not([type=range]),select')) return;
    e.preventDefault();
    versus.toggle();
  });
  setupTyping($('dk-right'));
  $('dk-zoom').onclick = () => zoom.toggle();
  $('dk-reset').onclick = reset;
  $('dk-retry').onclick = send;
  $('dk-keep').onclick = async () => {
    const name = await askText(tr('Guardar como receta'));
    if (!name) return;
    try {
      const settings = { ...now, dynamicRange: rangeOf(now, shot) };
      await keep(name, settings);
      say(exposure ? tr`Receta «${name}» guardada, sin la exposición` : tr`Receta «${name}» guardada`);
      drawLists();
    } catch (e) { say('', e.message); }
  };
  $('dk-form').onsubmit = async (e) => {
    e.preventDefault();
    const mine = photo, dest = $('dk-dest').value;
    if (busy || !ready || !done()) return;
    busy = true;
    say(tr('Revelando a tamaño completo…'));
    draw();
    try {
      const r = await api('/api/darkroom/save', { id: mine.id, ...choice(), dest, root: state.root });
      localStorage.setItem('export-dest', dest);
      if (photo === mine) say(tr`Guardada: ${r.saved}`, sentence(r.notes));
      leave = await saved(r.photo);
    } catch (x) { if (photo === mine) await fail(x); }
    if (photo === mine) { busy = false; draw(); develop(); }
  };
  $('dk-close').onclick = () => $('darkroom').close();
  $('darkroom').onclose = () => {
    clearTimeout(waiting);
    photo = null;
    zoom.off();
    versus.clear();
    forget();
    $('dk-old').firstElementChild.removeAttribute('src');
    $('dk-image').removeAttribute('src');
    api('/api/darkroom/close', {}).catch(() => {}); // suelta la cámara
    leave?.();
    leave = null;
  };

  return {
    open(p) {
      photo = p; shot = now = recipe = null; exposure = 0; ready = busy = before = kelvin = false;
      forget();
      $('dk-why').textContent = '';
      $('dk-name').textContent = p.name;
      $('dk-dest').value = folder();
      $('darkroom').showModal();
      return send();
    },
  };
}
