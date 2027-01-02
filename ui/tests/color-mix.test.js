import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLORS, applyMix, cleanMix, familyOf, mixRail } from '../color-mix.js';
import { applyTone, cleanEdit, geometryOnly, portable } from '../develop.js';

const one = (rgb, mix) => { const px = Uint8Array.from(rgb); applyMix(px, 3, mix); return [...px]; };
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test('solo cambia el color elegido, y los grises nunca', () => {
  const mix = { green: [0, -100, 0] };
  assert.deepEqual([one([200, 40, 40], mix), one([90, 90, 90], mix), one([40, 60, 220], mix)], [[200, 40, 40], [90, 90, 90], [40, 60, 220]]);
  const [r, g, b] = one([40, 180, 40], mix);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 1, 'verde sin saturación: gris');
});
test('girar el tono conserva la luz y aclarar la sube', () => {
  const sky = [70, 120, 200], turned = one(sky, { blue: [-100, 0, 0] });
  assert.ok(turned[1] > sky[1] && Math.abs(luma(turned) - luma(sky)) < 1.5, `${turned}`);
  assert.ok(luma(one(sky, { blue: [0, 0, 60] })) > luma(sky) * 1.2 && luma(one(sky, { blue: [0, 0, -60] })) < luma(sky) * 0.8);
});
test('entre tonos vecinos no hay saltos', () => {
  const mix = { red: [100, -60, 50], orange: [-100, 80, -50], blue: [50, 100, -100], magenta: [-80, -100, 90] };
  let last;
  for (let h = 0; h <= 6.001; h += 0.01) {
    const f = (n) => { const k = (n + h) % 6; return Math.round(200 - 140 * Math.max(0, Math.min(k, 4 - k, 1))); }, now = one([f(5), f(3), f(1)], mix);
    if (last) assert.ok(now.every((v, i) => Math.abs(v - last[i]) <= 12), `${h}: ${last} → ${now}`);
    last = now;
  }
});
test('se valida, viaja con la luz y el color, y se aplica después de ellos', () => {
  assert.deepEqual(cleanMix({ red: [0, 0, 0], blue: [900, -0.2, 3.6], otro: 1 }), { blue: [100, 0, 4] });
  for (const bad of [3, [], { red: 5 }, { red: [1, 2] }, { blue: [1, 'a', 0] }]) assert.throws(() => cleanMix(bad));
  const e = cleanEdit({ turns: 1, mix: { green: [10, 0, 0] } });
  assert.deepEqual([portable(e), geometryOnly(e)], [{ mix: { green: [10, 0, 0] } }, { turns: 1 }]);
  const a = applyTone(Uint8Array.from([40, 160, 60]), 3, { exposure: 0.5, mix: { green: [30, -40, 20] } });
  assert.deepEqual([...a], one(applyTone(Uint8Array.from([40, 160, 60]), 3, { exposure: 0.5 }), { green: [30, -40, 20] }));
});
// Un cielo casi gris, con el tono bailando un nivel: punto a punto salían manchas de más de 20 niveles.
test('en lo liso no salen manchas, y en un borde el ajuste no se pasa al otro lado', () => {
  const w = 200, h = 60, draw = (at) => Uint8Array.from({ length: w * h * 3 }, (_, i) => { const n = i / 3 | 0; return at(n % w, n / w | 0)[i % 3]; });
  const row = (px, c) => Array.from({ length: 160 }, (_, i) => px[(30 * w + 20 + i) * 3 + c]), span = (v) => Math.max(...v) - Math.min(...v);
  const mix = { orange: [0, 0, 100], yellow: [0, 0, -100], green: [0, 0, -100], blue: [0, 0, -100] }, size = { w, h, long: 2000 };
  const sky = draw((x, y) => { const k = (x * 7 + y * 13) % 3; return [188 + k, 186, 176 + 2 * ((x + y) % 2)]; }), loose = sky.slice();
  applyMix(loose, 3, mix); applyMix(sky, 3, mix, size);
  assert.ok(span(row(sky, 1)) <= 8 && span(row(loose, 1)) > 20, `${span(row(sky, 1))} ${span(row(loose, 1))}`);
  const edge = draw((x) => (x < 100 ? [60, 110, 200] : [200, 140, 80])), was = edge.slice();
  applyMix(edge, 3, { blue: [0, 0, -100] }, size);
  const at = (px, x) => px[(30 * w + x) * 3 + 1];
  assert.ok(at(edge, 97) < at(was, 97) * 0.65, `${at(edge, 97)}`);
  assert.ok(Math.abs(at(edge, 102) - at(was, 102)) <= 6, `${at(edge, 102)}`);
});
// El motor en Rust comprueba estos mismos valores.
test('los colores son los que usa la exportación', () => {
  for (const { mix, colors } of JSON.parse(readFileSync(new URL('fixtures/mix.json', import.meta.url)))) for (const [from, to] of colors) assert.deepEqual(one(from, mix), to);
});

test('la barra de cada control enseña a qué color lleva', () => {
  const stops = (...a) => [...mixRail(...a).matchAll(/rgb\((\d+) (\d+) (\d+)\)/g)].map((m) => m.slice(1).map(Number));
  const [cyan, , same, , violet] = stops('blue', [0, 0, 0], 0);
  assert.deepEqual(same, [0x3f, 0x74, 0xdd], 'en el centro, el color tal cual');
  assert.ok(cyan[1] > same[1] && violet[0] > same[0], `${cyan} / ${violet}`);
  const spread = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b), sat = stops('blue', [0, 0, 0], 1);
  assert.ok(spread(sat[0]) < spread(same) / 4 && spread(sat[4]) > spread(sat[2]));
  assert.notDeepEqual(stops('blue', [-100, 0, 0], 1)[2], same, 'cuenta con los otros dos controles');
  for (const [key] of COLORS) assert.equal(new Set(stops(key, [0, 0, 0], 0).map(String)).size, 5, key);
});

test('cada color de la lista se reconoce en la foto, y los grises no son de ninguno', () => {
  for (const [key, , , hex] of COLORS) assert.equal(familyOf([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))), key);
  assert.equal(familyOf([250, 30, 45]), 'red'); // el rojo está a los dos lados del principio de la rueda
  assert.deepEqual([familyOf([120, 120, 120]), familyOf([0, 0, 0]), familyOf([240, 236, 232])], [null, null, null]);
});
// Aclarar los naranjas dejaba un atardecer en blanco y amarillo: cada canal se cortaba por su lado.
test('aclarar o saturar un color no lo quema ni lo cambia de tono', () => {
  const hue = ([r, g, b]) => Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI;
  for (const px of [[250, 180, 110], [255, 200, 120], [235, 150, 70]]) for (const v of [[0, 0, 60], [0, 80, 0], [0, 60, 60]]) {
    const out = one(px, { orange: v, red: v, yellow: v });
    assert.ok(Math.abs(hue(out) - hue(px)) < 5, `${px} → ${out}`);
  }
  const dark = one([120, 80, 50], { orange: [0, 0, 60], red: [0, 0, 60], yellow: [0, 0, 60] });
  assert.ok(dark[0] > 150, `lo oscuro sí se aclara: ${dark}`);
});
