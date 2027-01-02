// C1–C7 y las recetas en el móvil: verlas y crear una nueva.
import { $, el } from './dom.js';
import { photoCount, tr } from './i18n.js';
import { defaults, parseRecipeText } from './options.js';
import { drawSettings, slotName, fillForm, readForm, syncForm } from './recipe-view.js';
import { versionName } from './recipe-groups.js';

/** `see` enseña las fotos de una receta. */
export function setupRecipes({ api, state, load, say, see }) {
  function drawSlots() {
    const at = (n) => state.slots.find((s) => s.slot === n);
    state.slot ??= state.slots[0]?.slot ?? 1;
    $('slot-tabs').replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map((n) => {
      const b = el('button', at(n) ? '' : 'none', `C${n}`);
      b.setAttribute('aria-pressed', n === state.slot);
      b.onclick = () => { state.slot = n; drawSlots(); };
      return b;
    }));
    const s = at(state.slot);
    $('slot-name').className = s ? '' : 'dim';
    $('slot-name').textContent = s ? slotName(s, state.recipes) : tr('Sin receta. Asígnala en el ordenador.');
    drawSettings($('slot-settings'), s?.settings);
  }

  function drawRecipes() {
    $('recipes').replaceChildren(...state.recipes.map((r) => {
      const b = el('button', 'row');
      b.append(el('span', '', versionName(state.families, r)), el('span', '', r.count ? photoCount(r.count) : tr('sin fotos')));
      b.onclick = () => {
        $('r-name').textContent = r.name;
        drawSettings($('r-settings'), r.settings);
        $('r-photos').hidden = !r.count;
        $('r-photos').textContent = tr`Ver ${photoCount(r.count)}`;
        $('r-photos').onclick = () => { $('recipe').close(); see(r); };
        $('r-base').onclick = () => { $('recipe').close(); openEditor(r.settings); };
        $('recipe').showModal();
      };
      return b;
    }));
  }

  function openEditor(settings) {
    $('e-form').reset();
    $('e-status').textContent = '';
    fillForm($('e-fields'), settings);
    $('editor').showModal();
  }
  $('new').onclick = () => openEditor(defaults());
  $('e-fields').onchange = () => syncForm($('e-fields'));
  $('e-parse').onclick = () => {
    const { settings, recognized, missing } = parseRecipeText($('e-text').value);
    if (recognized) fillForm($('e-fields'), settings);
    $('e-status').textContent = !recognized ? tr('No reconozco ningún ajuste en ese texto.') : missing.length ? tr`Revisa lo que no venía en el texto: ${missing.join(', ')}` : tr('Todo reconocido. Revísalo y ponle nombre.');
  };
  $('e-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/recipes', { name: $('e-name').value, settings: readForm($('e-fields')) });
      $('editor').close();
      await load();
      say(tr('Receta guardada'));
    } catch (err) { $('e-status').textContent = err.message; $('e-status').scrollIntoView({ block: 'center' }); }
  };
  $('r-close').onclick = () => $('recipe').close();
  $('e-close').onclick = () => $('editor').close();
  return { drawSlots, drawRecipes };
}
