// Preguntas cortas con el aspecto de la app, en lugar de los avisos del navegador. Una promesa por pregunta.
import { tr } from './i18n.js';
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });

function open({ title, note, field, value = '', ok, cancel = tr('Cancelar') }) {
  return new Promise((done) => {
    const box = el('dialog', 'modal ask'), form = el('form'), foot = el('div', 'foot');
    box.setAttribute('aria-label', title);
    form.append(el('h2', '', title));
    if (note) form.append(el('p', 'dim', note));
    let input;
    if (field) {
      const label = el('label', '', field);
      input = Object.assign(el('input'), { value, maxLength: 260, spellcheck: false });
      label.append(input);
      form.append(label);
    }
    let answer = null;
    if (cancel) foot.append(Object.assign(el('button', '', cancel), { type: 'button', onclick: () => box.close() }));
    foot.append(el('button', 'main', ok));
    form.append(foot);
    form.onsubmit = (e) => {
      e.preventDefault();
      answer = input ? input.value.trim() : true;
      if (answer) box.close(); else input.focus();
    };
    // Lo que se teclea aquí no es para los atajos de la pantalla de debajo.
    box.onkeydown = (e) => e.stopPropagation();
    box.onclose = () => { box.remove(); done(answer); };
    box.append(form);
    document.body.append(box);
    box.showModal();
    (input ?? foot.lastChild).focus();
    input?.select();
  });
}

/** Pide un texto: lo escrito, sin espacios alrededor, o null si se cancela. */
export const askText = (title, { field = tr('Nombre'), ok = tr('Guardar'), ...rest } = {}) => open({ title, field, ok, ...rest });
/** Pide confirmación. `ok` dice qué va a pasar. */
export const sure = async (title, ok, note) => !!await open({ title, ok, note });
/** Cuenta algo que no cabe en la pantalla. */
export const tell = (title) => open({ title, ok: tr('Entendido'), cancel: '' });
