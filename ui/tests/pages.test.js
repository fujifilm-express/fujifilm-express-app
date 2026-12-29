import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

for (const page of ['index.html', 'mobile.html']) test(`${page} no repite identificadores`, () => {
  const ids = [...readFileSync(new URL(`../${page}`, import.meta.url), 'utf8').matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});
