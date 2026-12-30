import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Un trazo de SVG sin estilo sale negro y no se puede coger.
test('cada marca que se dibuja sobre la foto tiene su estilo', () => {
  const ui = new URL('../', import.meta.url), css = readFileSync(new URL('retouch.css', ui), 'utf8');
  const styled = new Set([...css.matchAll(/^\.marks ([^{]+)\{/gm)].flatMap(([, s]) => [...s.matchAll(/\.([a-z]+)/g)].map((m) => m[1])));
  const used = readdirSync(ui).filter((f) => /^(masks|heal)-view\.js$/.test(f)).flatMap((f) => [...readFileSync(new URL(f, ui), 'utf8').matchAll(/(?:svg|ring)\(([^;]*)/g)].flatMap(([, args]) => [...args.matchAll(/'((?:line|area|grab|dot|hit)[a-z ]*)'/g)].flatMap((m) => m[1].split(' '))));
  assert.ok(used.includes('hit') && used.includes('grab') && used.includes('dot'));
  assert.deepEqual([...new Set(used)].filter((c) => !styled.has(c)), []);
});
