// La pantalla de carga: se queda hasta que la biblioteca está leída y pintada, para que al quitarla no se mueva nada.
import { $ } from './dom.js';

const PATIENCE = 5000, PAINT = 2500; // ms: lo que se espera a leer la carpeta y, después, a las miniaturas
const wait = (ms) => new Promise((yes) => setTimeout(yes, ms));

/** Espera a `opening` y a que se vean las fotos de `view`. Un disco lento o una foto que no llega no pueden dejar la app tapada. */
export async function finishSplash(opening, view, { patience = PATIENCE, paint = PAINT } = {}) {
  await Promise.race([opening, wait(patience)]);
  await Promise.race([painted(view), wait(paint)]);
  const splash = $('splash');
  splash.classList.add('done');
  setTimeout(() => splash.remove(), 250);
}
const frame = () => new Promise((yes) => requestAnimationFrame(yes));
async function painted(view) {
  await frame(); await frame(); await frame(); // las tarjetas se rellenan al ver que están a la vista
  const box = view.getBoundingClientRect(), seen = (i) => { const r = i.getBoundingClientRect(); return r.width > 0 && r.bottom > box.top && r.top < box.bottom; };
  await Promise.all([...view.querySelectorAll('img')].filter(seen).map((i) => i.decode().catch(() => {})));
  await frame();
}
