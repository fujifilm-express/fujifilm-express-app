// Piezas con las que se montan todas las pantallas. Ninguna otra las vuelve a escribir: `ui/tests/shared.test.js` lo comprueba.

export const $ = (id) => document.getElementById(id);
export const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
/** Como `el`, con cualquier propiedad y lo que lleva dentro. */
export const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
/** Botón que no envía el formulario en el que está. `more`: otras propiedades. */
export const button = (cls, text, onclick, more) => Object.assign(el('button', cls, text), { type: 'button', onclick, ...more });
export const svg = (tag, cls, at) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); n.setAttribute('class', cls); for (const k in at) n.setAttribute(k, at[k]); return n; };
/** Imagen de una foto: `thumb`, `large`… Cambia de dirección cuando cambia la foto. */
export const src = (p, kind) => `/img/${kind}/${p.id}?v=${p.version}`;

/** Sigue al ratón o al dedo por toda la ventana, aunque salga de donde empezó, hasta que se suelta. Devuelve cómo dejarlo antes. */
export function follow(move, end) {
  const off = new AbortController(), on = (type, f) => addEventListener(type, f, { signal: off.signal });
  const stop = (e) => { off.abort(); end?.(e); };
  on('pointermove', move); on('pointerup', stop); on('pointercancel', stop);
  return stop;
}

/** Envuelve una acción para que lo que falle se cuente con `say`. `clear` borra antes el aviso anterior. */
export const guarded = (say, clear) => (fn) => async (...a) => { try { if (clear) say(''); await fn(...a); } catch (e) { say(e.message); } };
