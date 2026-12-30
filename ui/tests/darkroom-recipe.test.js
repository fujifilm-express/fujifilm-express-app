import test from 'node:test';
import assert from 'node:assert/strict';
import { complete, difference, ev, filterable, rangeOf, ranges, splitSim } from '../darkroom-recipe.js';
import { defaults } from '../options.js';

const shot = { ...defaults(), dynamicRange: 'DR200', whiteBalance: '5200K', wbRed: 2, monoWarmCool: null, monoMagentaGreen: null };

test('solo se pide a la cámara lo que cambia', () => {
  assert.deepEqual(difference(shot, complete(shot)), {});
  assert.deepEqual(difference(shot, { ...complete(shot), simulation: 'Astia', shadow: 1 }), { simulation: 'Astia', shadow: 1 });
  assert.deepEqual(difference(shot, { ...complete(shot), simulation: 'Acros+R', color: 3 }), { simulation: 'Acros+R' }, 'en blanco y negro no hay color');
  const mono = { ...shot, simulation: 'Acros', color: null, monoWarmCool: 0, monoMagentaGreen: 0 };
  assert.deepEqual(difference(mono, { ...complete(mono), simulation: 'Velvia' }), { simulation: 'Velvia' });
  assert.deepEqual(difference(mono, { ...complete(mono), simulation: 'Velvia', color: 2 }), { simulation: 'Velvia', color: 2 });
});
test('el rango dinámico no pasa del de la toma', () => {
  assert.deepEqual(ranges(shot), ['DR100', 'DR200']);
  assert.deepEqual(ranges({ dynamicRange: 'Prioridad Auto' }), ['Prioridad Auto', 'DR100']);
  assert.equal(rangeOf({ dynamicRange: 'DR400' }, shot), 'DR200');
  assert.equal(rangeOf({ dynamicRange: 'Auto' }, shot), 'DR200');
});
test('la exposición va en tercios y los filtros, aparte', () => {
  assert.deepEqual([0, 1, 2, 3, 4, -2, -3, 9].map(ev), ['0', '+⅓', '+⅔', '+1', '+1⅓', '−⅔', '−1', '+3']);
  assert.deepEqual(splitSim('Acros+Ye'), { film: 'Acros', filter: 'Ye' });
  assert.deepEqual(['Acros', 'Monochrome+R', 'Sepia', 'Velvia'].map(filterable), [true, true, false, false]);
});
