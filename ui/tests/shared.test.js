import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const at = new URL('../', import.meta.url);
const files = readdirSync(at).filter((f) => f.endsWith('.js')).map((name) => ({ name, text: readFileSync(new URL(name, at), 'utf8') }));
const SHARED = { 'dom.js': ['$', 'el', 'make', 'button', 'svg', 'src', 'follow'], 'num.js': ['clamp', 'smooth'], 'i18n.js': ['tr', 'plural', 'photoCount', 'localized'] };

test('las piezas comunes se escriben una sola vez', () => {
  for (const [home, names] of Object.entries(SHARED)) for (const n of names) {
    const again = new RegExp(`^(?:export )?(?:const|let|function) ${n.replace('$', '\\$')}(?![\\w$])`, 'm');
    assert.deepEqual(files.filter((f) => again.test(f.text)).map((f) => f.name), [home], `${n} es de ${home}: impórtalo`);
  }
  for (const f of files) if (f.name !== 'dom.js') assert.doesNotMatch(f.text, /document\.(getElementById|createElement)\w*\(/, `${f.name}: usa las piezas de dom.js`);
});

test('nada tapa una pieza común importada', () => {
  for (const f of files) for (const m of f.text.matchAll(/^import \{([^}]*)\} from '\.\/(?:dom|num|i18n)\.js'/gm)) for (const name of m[1].split(',').map((n) => n.trim())) {
    assert.doesNotMatch(f.text, new RegExp(`(?:const|let|function) ${name.replace('$', '\\$')}(?![\\w$])`), `${f.name}: otra cosa se llama ${name}`);
  }
});

test('cada módulo importa solo lo que usa', () => {
  for (const f of files) for (const m of f.text.matchAll(/^import \{([^}]*)\} from/gm)) for (const item of m[1].split(',')) {
    const name = item.trim().split(' as ').at(-1);
    if (!name) continue;
    const rest = f.text.replace(/^import .*$/gm, '');
    assert.ok(new RegExp(`(?<![\\w$])${name.replace('$', '\\$')}(?![\\w$])`).test(rest), `${f.name} importa ${name} y no lo usa`);
  }
});
