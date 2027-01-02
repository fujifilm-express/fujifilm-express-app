// Reparte la vista previa del retoque en franjas, una por núcleo: así se ve siempre a su tamaño, también al arrastrar.
import { LEVELS, blursFor, inColor, rowsFor } from './detail.js';
import { focusTones, margin, ownBlurs, rowsUsed, sharedTones } from './masks.js';
import { cellOf } from './tone-soft.js';

/** Franjas de `h` filas, casi iguales, que empiezan en un múltiplo de `cell`. Cada una se calcula desde `from` hasta `to`, con `more` filas de más. */
export function split(h, count, cell = 1, more = 0) {
  const n = Math.max(1, Math.min(count, Math.floor(h / cell))), at = (i) => (i === n ? h : Math.round(h * i / n / cell) * cell);
  return Array.from({ length: n }, (_, i) => ({ y: at(i), h: at(i + 1) - at(i), from: Math.max(0, at(i) - more), to: Math.min(h, at(i + 1) + more) }));
}

/** Prepara las máscaras para mandarlas: de cada trazo, solo los puntos nuevos. */
export function packMasks() {
  const ids = new WeakMap();
  let count = 0, sent = new Map();
  const idOf = (o) => { if (!ids.has(o)) ids.set(o, ++count); return ids.get(o); };
  return (list) => {
    const now = new Map();
    const one = (m) => {
      const { strokes, zones, ...rest } = m;
      return { id: idOf(m), rest, zones: zones?.map(one), strokes: strokes?.map((s) => {
        if (s.p.length < (sent.get(idOf(s)) ?? 0)) ids.delete(s); // un trazo solo crece; si no, es otro
        const id = idOf(s), from = sent.get(id) ?? 0, { p, ...own } = s;
        now.set(id, p.length);
        return { id, own, from, p: p.slice(from) };
      }) };
    };
    const out = list.map(one);
    sent = now;
    return out;
  };
}
/** El otro lado: conserva las mismas máscaras y trazos de una vez a otra, y con ellos lo que ya estaba calculado. */
export function keepMasks() {
  let masks = new Map(), strokes = new Map();
  return {
    read(list) {
      const m2 = new Map(), s2 = new Map();
      const one = ({ id, rest, zones, strokes: own }) => {
        const m = masks.get(id) ?? {};
        for (const k in m) delete m[k];
        Object.assign(m, rest);
        if (zones) m.zones = zones.map(one);
        if (own) m.strokes = own.map((s) => {
          const kept = strokes.get(s.id) ?? { p: [] };
          Object.assign(kept, s.own);
          if (s.p.length) kept.p.push(...s.p);
          s2.set(s.id, kept);
          return kept;
        });
        m2.set(id, m);
        return m;
      };
      const out = list.map(one);
      masks = m2; strokes = s2;
      return out;
    },
  };
}

/** Los desenfoques que pide un ajuste; si pide un nivel, todos: se hacen a la vez, y al subir el control no hay una pausa en cada uno. */
const ahead = (tone, long) => { const kinds = blursFor(tone, long); return kinds.some((k) => LEVELS.includes(k)) ? [...new Set([...kinds, ...LEVELS])] : kinds; };
const mapIds = new WeakMap(); // lo encontrado en cada foto, para mandarlo una vez
let mapCount = 0;
const mapId = (m) => { if (!m) return 0; if (!mapIds.has(m)) mapIds.set(m, ++mapCount); return mapIds.get(m); };

const LIMIT = 8000; // ms sin respuesta para darlos por perdidos
const start = () => new Worker(new URL('./retouch-worker.js', import.meta.url), { type: 'module' });
/** `live` dice si se puede contar con ellos. Hasta que respondan, o si fallan, la foto se calcula como siempre. */
export function setupStrips({ count = Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)), make = start } = {}) {
  let team = [], live = false, next = 0, photo = {}, shown = '', source = {}, behind = false;
  const pack = packMasks();
  const waiting = new Map();
  const fail = () => { live = false; for (const w of waiting.values()) { clearTimeout(w.timer); w.no(new Error('retouch-worker')); } waiting.clear(); for (const w of team) w.terminate(); team = []; };
  const ask = (w, m, move = []) => new Promise((yes, no) => { const id = ++next; waiting.set(id, { yes, no, timer: setTimeout(fail, LIMIT) }); w.postMessage({ ...m, id }, move); });
  try {
    team = Array.from({ length: count }, make);
    for (const w of team) {
      w.onmessage = ({ data }) => { const job = waiting.get(data.id); if (!job) return; clearTimeout(job.timer); waiting.delete(data.id); job.yes(data.data); };
      w.onerror = w.onmessageerror = fail;
    }
    Promise.all(team.map((w) => ask(w, { what: 'ready', count }))).then(() => { live = true; }, () => {});
  } catch { fail(); }
  /** Da a cada uno las filas de la foto que usa. Si la misma foto se está girando, entera y una sola vez. */
  function sendSource({ key, pixels }, need, line) {
    const same = source.key === key;
    if (same && need.every(([a, b], i) => a >= (source.held[i]?.[0] ?? Infinity) && b <= source.held[i][1])) return;
    const data = pixels(), held = same ? need.map(() => [0, data.length / line]) : need;
    held.forEach(([a, b], i) => { const own = data.slice(a * line, b * line); team[i].postMessage({ what: 'source', data: own, top: a }, [own.buffer]); });
    source = { key, held };
  }
  const join = (rows, parts, w) => { const all = new Uint8ClampedArray(rows.reduce((n, r) => n + r.h, 0) * w * 4); rows.forEach((r, i) => all.set(parts[i].subarray((r.y - r.from) * w * 4, (r.y - r.from + r.h) * w * 4), r.y * w * 4)); return all; };
  return {
    get live() { return live; },
    /** La última vez, el desenfoque de alguna capa salió con su forma anterior: falta dibujarla otra vez en reposo. */
    get behind() { return behind; },
    /** Lo mismo que `draw` de `setupPaint`, pero lo devuelve cuando esté. De una en una. Si la foto está girada o con la perspectiva corregida, en vez de `pixels` vale `bent`: la foto sin encuadrar.
     *  Con `rough`, mientras algo se mueve, una capa que cambia de forma conserva su desenfoque: rehacerlo a cada paso frenaba el pincel. */
    async draw({ key, pixels, bent, haze, edit, masks, place, maps = {}, tint, rough = false, ...job }) {
      const [base, degrees, frame, win] = place, long = Math.max(base.w, base.h), more = margin(edit, masks, long), rows = split(win.h, team.length, cellOf(long), more), mark = `${key} ${more}`;
      const each = (what) => Promise.all(rows.map((r, i) => ask(team[i], what({ ...win, y: win.y + r.from, h: r.to - r.from }, r)))), slice = (data, r, k) => data.slice(r.from * win.w * k, r.to * win.w * k);
      const give = (what, data, k) => rows.forEach((r, i) => { const own = slice(data, r, k); team[i].postMessage({ what, data: own }, [own.buffer]); });
      if (photo.key !== mark) {
        if (bent) sendSource(bent, rows.map((r) => rowsUsed(base, degrees, frame, { ...win, y: win.y + r.from, h: r.to - r.from })), base.w * 4);
        // Lo que gira cada uno se lo queda; `whole` solo hace falta para el detalle.
        const data = bent ? null : pixels();
        if (data) give('strip', data, 4); else await each((part) => ({ what: 'warp', at: [base, degrees, frame, part] }));
        photo = { key: mark, whole: async () => data ?? join(rows, await each(() => ({ what: 'give' })), win.w), blurs: new Set(), own: new Map() };
      }
      // Cada desenfoque se hace una vez por foto, en pequeño, y luego cada franja amplía su parte.
      const tones = [edit, ...focusTones(edit, masks)];
      if (haze && !photo.haze && tones.some((t) => t.dehaze)) { photo.haze = true; const found = haze(); for (const w of team) w.postMessage({ what: 'haze', haze: found }); }
      const deal = (what, soft, own) => rows.forEach((r, n) => { const part = soft.map((s) => rowsFor(s, r.from, r.to)); team[n].postMessage({ what, soft: part, w: win.w, from: r.from, to: r.to, own }, part.map((s) => s.out.buffer)); });
      const list = pack(masks), seen = Object.keys(maps).map((k) => `${k}${mapId(maps[k])}`).join(), fresh = seen !== shown;
      shown = seen;
      for (const w of team) w.postMessage({ what: 'masks', masks: list, ...(fresh && { maps: { ...maps } }) });
      const need = [...new Set([edit, ...sharedTones(edit, masks, maps)].flatMap((t) => ahead(t, long)))].filter((k) => !photo.blurs.has(k));
      let late = false;
      // Los de una capa que no se mezcla con lo de fuera cambian con su forma.
      const own = ownBlurs(place, masks, maps).flatMap(({ name, key, tone }) => ahead(tone, long).map((kind) => ({ name, key, kind, at: `${kind}@${name}` }))).filter((o) => photo.own.get(o.at) !== o.key && !(rough && photo.own.has(o.at) && (late = true)));
      behind = late;
      if (own.length) {
        const now = photo, from = await now.whole(), done = await Promise.all(own.map(({ name, kind }, i) => ask(team[i % team.length], { what: 'blur', from, kind, w: win.w, h: win.h, long, mask: name, at: place })));
        own.forEach((o, i) => { deal(o.at, done[i], true); now.own.set(o.at, o.key); });
      }
      if (need.length) {
        // Los de color, cada color a uno: así todos tienen trabajo.
        const own = photo, from = await own.whole();
        let turn = 0;
        const done = await Promise.all(need.map(async (kind) => (await Promise.all((inColor(kind) ? [[0], [1], [2]] : [undefined]).map((only) => ask(team[turn++ % team.length], { what: 'blur', from, kind, only, w: win.w, h: win.h, long })))).flat()));
        need.forEach((kind, i) => { deal(kind, done[i]); own.blurs.add(kind); });
      }
      // Las filas de más solo se acaban si alguna capa las va a mirar.
      const parts = await each((part, r) => ({ what: 'draw', tint: tint ? masks.indexOf(tint) : -1, job: { ...job, only: masks.length ? undefined : [r.y - r.from, r.h], edit: { ...edit, masks: undefined }, place: [base, degrees, frame, part] } }));
      return join(rows, parts, win.w);
    },
    clear() { photo = {}; source = {}; for (const w of team) w.postMessage({ what: 'clear' }); },
  };
}
