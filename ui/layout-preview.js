// Vista previa de un layout: se pasa página a página, como al publicarlo. Un carrusel se desliza; una historia salta.
import { tr } from './i18n.js';
import { icon } from './icons.js';
import { paint } from './layouts-view.js';

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const button = (cls, text, label, onclick) => { const b = Object.assign(el('button', cls, text), { type: 'button', onclick }); b.setAttribute('aria-label', label); return b; };

/** `closed` recibe la página en la que se ha cerrado. */
export function setupPreview({ photo, src, kind, closed }) {
  let doc = null, page = 0, width = 1;
  const box = Object.assign(el('dialog'), { id: 'y-show' });
  const count = el('span', 'count'), marks = el('div', 'marks'), view = el('div', 'view'), paper = el('div', 'paper bare'), stops = el('div', 'stops');
  const back = button('turn', '‹', tr('Página anterior'), () => go(page - 1)), next = button('turn', '›', tr('Página siguiente'), () => go(page + 1));
  const top = el('div', 'topbar'), left = el('div'), right = el('div'), leave = button('quiet leave', tr('Volver'), tr('Volver al layout'), () => box.close()), middle = el('div', 'middle');
  count.setAttribute('role', 'status');
  leave.prepend(icon('left'));
  left.append(leave);
  right.append(count);
  top.append(left, el('h2', '', tr('Vista previa')), right);
  view.append(paper, stops);
  middle.append(back, view, next);
  box.append(top, middle, marks);
  document.body.append(box);
  const story = () => doc.w * 16 === doc.h * 9;

  function show() {
    count.textContent = tr`${page + 1} de ${doc.pages}`;
    back.disabled = page === 0;
    next.disabled = page === doc.pages - 1;
    [...marks.children].forEach((m, n) => { m.className = n === page ? 'on' : story() && n < page ? 'past' : ''; });
  }
  function go(to, instant = story()) {
    page = Math.min(doc.pages - 1, Math.max(0, to));
    view.scrollTo({ left: page * width, behavior: instant ? 'instant' : 'smooth' });
    show();
  }
  /** Páginas de un número entero de puntos, para que ninguna asome en la de al lado. */
  function fit() {
    const sides = matchMedia('(pointer:coarse)').matches ? 0 : 140;
    width = Math.max(80, Math.floor(Math.min(box.clientWidth - sides, (box.clientHeight - 130) * doc.w / doc.h)));
    const scale = width / doc.w;
    paint(paper, doc, scale, photo, src, kind);
    view.style.cssText = `width:${width}px;height:${Math.floor(doc.h * scale)}px`;
    stops.replaceChildren(...Array.from({ length: doc.pages }, () => Object.assign(el('i'), { style: `width:${width}px` })));
    go(page, true);
  }
  // Al deslizar con el dedo o la rueda, el número sigue a la página que más se ve.
  let settle;
  view.onscroll = () => {
    clearTimeout(settle);
    settle = setTimeout(() => { if (doc) { page = Math.min(doc.pages - 1, Math.round(view.scrollLeft / width)); show(); } }, 80);
  };
  let turned = 0;
  view.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    if (e.timeStamp - turned < 250) return; // un giro de rueda son varios avisos
    turned = e.timeStamp;
    go(page + Math.sign(e.deltaY));
  }, { passive: false });
  view.onclick = (e) => { if (story()) go(page + (e.clientX - view.getBoundingClientRect().left < width / 3 ? -1 : 1)); };
  box.onkeydown = (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (by) { e.preventDefault(); go(page + by); }
  };
  box.onclose = () => { clearTimeout(settle); doc = null; paper.replaceChildren(); closed?.(page); };
  addEventListener('resize', () => { if (doc) fit(); });

  return (d, from = 0) => {
    doc = structuredClone(d);
    page = from;
    box.classList.toggle('story', story());
    marks.replaceChildren(...Array.from({ length: doc.pages }, () => el('i')));
    marks.hidden = doc.pages < 2;
    box.showModal();
    fit();
    (doc.pages > 1 ? next.disabled ? back : next : leave).focus();
  };
}
