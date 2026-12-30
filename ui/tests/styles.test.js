import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const sheets = readdirSync(new URL('..', import.meta.url)).filter((f) => f.endsWith('.css'));
const base = read('base.css');

test('los colores, los tamaños de letra y los radios salen de base.css', () => {
  for (const name of sheets.filter((f) => f !== 'base.css')) {
    // Una variable propia (`--rail:…`) sí puede llevar colores: tiene nombre y se ve de dónde sale.
    const loose = [...read(name).matchAll(/\{([^{}]*)\}/g)].flatMap(([, body]) => body.split(';')).filter((d) => !/^\s*--/.test(d))
      .filter((d) => /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(d) || /font(-size)?:[^;]*\dpx/.test(d) || /border-radius:[^;]*(?<![\d.])(?:[3-9]|\d\d+)px/.test(d));
    assert.deepEqual(loose, [], `${name}: usa una variable de base.css`);
  }
});

test('todas las variables que se usan existen', () => {
  const all = sheets.map(read).join('\n'), code = readdirSync(new URL('..', import.meta.url)).filter((f) => f.endsWith('.js')).map(read).join('\n');
  const known = new Set([...all.matchAll(/(--[\w-]+)\s*:/g), ...code.matchAll(/['"`](--[\w-]+)/g)].map((m) => m[1]));
  const missing = [...all.matchAll(/var\((--[\w-]+)(,?)/g)].filter((m) => !m[2] && !known.has(m[1])).map((m) => m[1]);
  assert.deepEqual([...new Set(missing)], []);
});

test('el ordenador y el móvil cargan la base antes que sus pantallas', () => {
  for (const page of ['index.html', 'mobile.html']) assert.equal(/rel="stylesheet" href="\/([\w.]+)"/.exec(read(page))[1], 'base.css');
  assert.match(base, /:root\{/);
});

test('las preguntas usan las ventanas de la app, no las del navegador', () => {
  for (const f of readdirSync(new URL('..', import.meta.url)).filter((x) => x.endsWith('.js'))) assert.doesNotMatch(read(f), /(?<![\w.])(?:confirm|prompt|alert)\(/, f);
});
