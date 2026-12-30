// Tira de fotos de la pantalla de retoque: las de alrededor, para cambiar sin salir.
const AROUND = 30;
/** Las fotos que se enseñan alrededor de la que está en `at`. */
export const nearby = (list, at) => list.slice(Math.max(0, at - AROUND), at + AROUND + 1);

/** `photos` son las de alrededor, con su miniatura; `pick` recibe la elegida. */
export function drawStrip(box, photos, current, pick) {
  box.hidden = photos.length < 2;
  box.replaceChildren(...photos.map((p) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', title: p.name, className: p.edited ? 'edited' : '', onclick: () => pick(p.id) });
    b.setAttribute('aria-label', p.name);
    if (p.id === current) b.setAttribute('aria-current', 'true');
    b.append(Object.assign(document.createElement('img'), { src: p.url, alt: '', loading: 'lazy', decoding: 'async' }));
    return b;
  }));
  const now = box.querySelector('[aria-current]');
  if (now) box.scrollLeft = now.offsetLeft - box.offsetLeft - (box.clientWidth - now.offsetWidth) / 2;
}
