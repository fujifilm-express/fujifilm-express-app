import test from 'node:test';
import assert from 'node:assert/strict';
import { finishSplash } from '../splash.js';

const never = new Promise(() => {}), tick = (ms) => new Promise((r) => setTimeout(r, ms));
/** Una galería con una miniatura a la vista, que tarda, y otra más abajo que no llega nunca. */
function page(ms) {
  const log = [], at = (top) => () => ({ top, bottom: top + 100, width: 100 });
  const splash = { classList: { add: () => log.push('fuera') }, remove() {} };
  globalThis.document = { getElementById: () => splash };
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 1);
  const seen = { getBoundingClientRect: at(10), decode: () => (ms === null ? never : tick(ms).then(() => log.push('miniatura'))) };
  return { log, view: { getBoundingClientRect: () => ({ top: 0, bottom: 500 }), querySelectorAll: () => [seen, { getBoundingClientRect: at(900), decode: () => never }] } };
}
test('la pantalla de carga espera a la biblioteca y a lo que se ve', async () => {
  const { log, view } = page(20);
  await finishSplash(tick(20).then(() => log.push('leída')), view);
  assert.deepEqual(log, ['leída', 'miniatura', 'fuera']);
});
test('ni un disco ni una foto que no contestan la dejan puesta', async () => {
  const { log, view } = page(null);
  await finishSplash(never, view, { patience: 20, paint: 20 });
  assert.deepEqual(log, ['fuera']);
});
