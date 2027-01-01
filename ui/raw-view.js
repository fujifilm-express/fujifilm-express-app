// Partir del RAW en vez del JPEG de la cámara. El motor imprime la foto con su luz y aquí se usa como si fuera la original.
import { $ } from './dom.js';
import { localized, tr } from './i18n.js';

/** Lo que calcula el motor sobre el RAF. El resto del retoque va después, igual que con el JPEG. */
export const LIGHT = ['exposure', 'highlights', 'shadows', 'temperature', 'tint'];
/** El retoque que queda por aplicar sobre una foto que ya trae su luz. */
export const afterRaw = (edit) => Object.fromEntries(Object.entries(edit).filter(([k]) => !LIGHT.includes(k)));
/** Lo que se pide al motor: solo lo que cambia la luz. */
export const lightOf = (edit) => JSON.stringify(Object.fromEntries(LIGHT.filter((k) => edit[k]).map((k) => [k, edit[k]])));

/** `ready(img)`: ha llegado una foto con otra luz. `choose(sí)`: se ha pulsado RAW o JPEG. `say`: lo que se cuenta al usuario. */
export function setupRaw({ ready, choose, say }) {
  let id = null, asked = null, here = null, failed = null, flying = false, turn = 0;
  const buttons = [$('r-from-jpeg'), $('r-from-raw')];
  buttons.forEach((b, i) => { b.onclick = () => { if (b.getAttribute('aria-pressed') !== 'true') choose(!!i); }; });
  /** Pide la última luz que se quiera. Mientras llega una no se piden más: las de en medio no se van a ver. */
  async function fetchIt() {
    if (flying || asked === null || asked === here) return;
    const mine = turn, light = asked;
    flying = true;
    try {
      if (here === null) say(tr('Revelando el RAW…'));
      const r = await fetch(`/raw?${new URLSearchParams({ id, light })}`);
      if (!r.ok) throw new Error(localized(await r.json()).error);
      const img = await createImageBitmap(await r.blob());
      if (mine !== turn) return;
      if (here === null) say('');
      here = light;
      if (asked !== null) ready(img);
    } catch (e) {
      if (mine === turn) { failed = `${turn} ${light}`; asked = null; say(e.message); }
    } finally { flying = false; fetchIt(); }
  }
  return {
    /** Otra foto. `has`: si tiene RAF. */
    begin(photo, has) { turn++; id = photo; asked = here = null; $('r-source').classList.toggle('none', !has); },
    /** Lo que necesita el retoque que se ve. Vale llamarlo en cada dibujo. */
    want(edit) {
      const light = edit.raw ? lightOf(edit) : null;
      if (light === asked || (light !== null && failed === `${turn} ${light}`)) return;
      asked = light;
      if (light === null) here = null;
      fetchIt();
    },
    sync(edit) { buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(!!edit.raw === !!i))); },
  };
}
