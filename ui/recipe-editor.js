// La ventana para crear una receta o cambiar una que aún no tiene fotos.
import { sure } from './ask.js';
import { $, guarded } from './dom.js';
import { tr } from './i18n.js';
import { defaults, parseRecipeText } from './options.js';
import { fillForm, readForm, syncForm } from './recipe-view.js';

/** Devuelve cómo abrirla: con qué receta, con qué nombre y si se cambia esa o se crea otra. */
export function setupRecipeEditor({ api, state, load, say }) {
  const action = guarded((t) => { $('e-status').textContent = t; });
  let editing = null; // firma de la receta sin fotos que se modifica, o null si es nueva

  /** Con `change` modifica esa receta, que aún no tiene fotos; si no, parte de sus ajustes para crear otra. */
  function open(recipe, name = '', change = false) {
    editing = change ? recipe.signature : null;
    $('e-title').textContent = editing ? tr('Editar receta') : name ? tr`Nueva versión de ${name}` : tr('Nueva receta');
    $('e-name').value = name;
    $('e-text').value = '';
    $('e-import').open = false;
    $('e-delete').hidden = !editing;
    $('e-status').textContent = '';
    fillForm($('e-fields'), recipe ? recipe.settings : defaults());
    $('editor').showModal();
    $('e-name').focus();
  }

  $('new').onclick = () => open(null);
  $('e-fields').onchange = () => syncForm($('e-fields'));
  $('e-close').onclick = () => $('editor').close();
  $('e-parse').onclick = () => {
    const { settings, recognized, missing } = parseRecipeText($('e-text').value);
    if (!recognized) { $('e-status').textContent = tr('No reconozco ningún ajuste en ese texto.'); return; }
    fillForm($('e-fields'), settings);
    $('e-status').textContent = missing.length ? tr`Revisa lo que no venía en el texto: ${missing.join(', ')}` : tr('Todo reconocido. Revísalo y ponle nombre.');
  };
  $('e-form').onsubmit = action(async (e) => {
    e.preventDefault();
    const { signature } = await api('/api/recipes', { name: $('e-name').value, settings: readForm($('e-fields')), replaces: editing });
    $('editor').close();
    await load();
    const r = state.recipes.find((x) => x.signature === signature);
    say(r?.count ? tr`Receta guardada. Coincide con ${r.count} fotos` : tr('Receta guardada'));
  });
  $('e-delete').onclick = action(async () => {
    if (!await sure(tr`¿Borrar la receta «${$('e-name').value}»?`, tr('Borrar'))) return;
    await api('/api/recipe', { signature: editing, name: '' });
    $('editor').close();
    await load();
  });
  return open;
}
