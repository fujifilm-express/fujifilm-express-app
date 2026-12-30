// Las plantillas del panel de un layout: las de la app y las propias.
import { sure } from './ask.js';
import { $, button, el, guarded } from './dom.js';
import { tr } from './i18n.js';
import { iconButton } from './icons.js';
import { TEMPLATES, applyOwn, applyTemplate, isText } from './layout.js';

/** `use(pages, put)` pone una plantilla y `current` da la de la página que se ve, para guardarla. */
export function setupTemplates({ api, templates, reread, say, use, current }) {
  const safely = guarded(say);
  $('y-templates').append(...TEMPLATES.map((t) => {
    const b = button('', '', () => use(t.pages, (d, p) => applyTemplate(d, p, t.id, d.margin, d.gap)), { title: t.label }), view = Object.assign(el('span', 'mini'), { style: `width:${32 * t.pages}px` });
    b.setAttribute('aria-label', t.label);
    const m = applyTemplate({ w: 32, h: 40, pages: t.pages, background: '#ffffff', items: [] }, 0, t.id, 8, 6).doc.items;
    view.append(...m.map((i) => Object.assign(el('i'), { style: `left:${i.x}px;top:${i.y}px;width:${i.w}px;height:${i.h}px` })));
    for (let p = 1; p < t.pages; p++) view.append(Object.assign(el('u'), { style: `left:${32 * p}px` }));
    b.append(view);
    return b;
  }));
  $('y-templates').children[TEMPLATES.findIndex((t) => t.pages > 1)].before(el('span', 'dim', tr('Collage en varias páginas')));
  // Plantillas propias: están en la biblioteca, así que valen para todos los layouts y también en el móvil.
  function drawOwn() {
    $('y-own').replaceChildren(...templates().map((t) => {
      const k = 40 / t.doc.h, box = el('span', 'own'), view = Object.assign(el('span', 'mini'), { style: `width:${t.doc.w * t.doc.pages * k}px` });
      const put = button('', '', () => use(t.doc.pages, (d, p) => applyOwn(d, p, t.doc)), { title: t.name });
      put.setAttribute('aria-label', tr`Plantilla ${t.name}`);
      view.append(...t.doc.items.map((i) => Object.assign(el('i', isText(i) ? 'words' : ''), { style: `left:${i.x * k}px;top:${i.y * k}px;width:${i.w * k}px;height:${i.h * k}px` })));
      for (let p = 1; p < t.doc.pages; p++) view.append(Object.assign(el('u'), { style: `left:${p * t.doc.w * k}px` }));
      put.append(view);
      const x = button('x', '✕', safely(async () => {
        if (!await sure(tr`¿Borrar la plantilla «${t.name}»?`, tr('Borrar'), tr('Los layouts en los que la has usado no cambian.'))) return;
        await api('/api/templates/delete', { id: t.id });
        await reread(); drawOwn();
      }));
      x.setAttribute('aria-label', tr`Borrar la plantilla ${t.name}`);
      box.append(put, x);
      return box;
    }));
  }
  const keep = Object.assign(el('dialog', 'modal'), { id: 'y-keep-as' }), form = el('form'), called = Object.assign(el('input'), { maxLength: 80, required: true }), told = el('p', 'warn');
  {
    const bar = el('div', 'bar'), label = el('label', '', tr('Nombre')), shut = iconButton('close', tr('Cerrar'), () => keep.close());
    told.setAttribute('role', 'alert');
    bar.append(el('h2', '', tr('Guardar como plantilla')), shut);
    label.append(called);
    form.append(bar, label, el('p', 'dim', tr('Guarda los marcos y textos de esta página, sin las fotos. Si una foto ocupa dos páginas, guarda las dos.')), told, el('button', 'main', tr('Guardar')));
    keep.append(form);
    document.body.append(keep);
  }
  let made = null;
  $('y-keep').onclick = safely(() => {
    made = current();
    called.value = tr`Plantilla ${templates().length + 1}`;
    told.textContent = '';
    keep.showModal();
    called.select();
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!made) return; // ya se está guardando
    const mine = made;
    made = null;
    try {
      await api('/api/templates', { name: called.value, doc: mine });
      keep.close();
      say(tr('Plantilla guardada'));
      await reread(); drawOwn();
    } catch (x) { made = mine; told.textContent = x.message; }
  };
  return { draw: drawOwn };
}
