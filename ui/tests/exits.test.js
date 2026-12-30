// La salida está siempre en el mismo sitio: ver «Pantallas completas» en AGENTS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const dialogs = (html) => [...html.matchAll(/<dialog id="([\w-]+)"([^>]*)>([\s\S]*?)<\/dialog>/g)].map(([, id, attrs, body]) => ({ id, small: /class="modal/.test(attrs), body }));

test('en el ordenador, las pantallas completas empiezan por «Volver» y los diálogos acaban su barra con la ✕', () => {
  const all = dialogs(page('index.html'));
  assert.ok(all.some((d) => d.small) && all.some((d) => !d.small));
  for (const { id, small, body } of all) {
    if (small) assert.match(body, /<div class="bar">(?:(?!<\/div>).)*data-icon="close"><\/button><\/div>/, id);
    else assert.match(body, /^\s*<div [^>]*class="topbar"[^>]*>\s*<div><button [^>]*class="quiet leave"/, id);
  }
});

test('en el móvil, todos los diálogos empiezan por la flecha de volver', () => {
  const all = dialogs(page('mobile.html'));
  assert.ok(all.length);
  for (const { id, body } of all) assert.match(body, /^\s*(?:<form[^>]*>\s*)?<div class="bar"><button [^>]*class="leave"/, id);
});
