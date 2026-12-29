import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/library.js';
import { signature, parseRecipe } from '../src/recipe.js';

test('planificador C1-C7', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fuji-'));
  const lib = new Library(dir);
  t.after(async () => { await lib.close(); rmSync(dir, { recursive: true }); });
  const recipe = (film, clarity) => parseRecipe({ 'FujiFilm:FilmMode': film, 'FujiFilm:Clarity': clarity });
  const [a, a2, b] = [recipe('Classic Chrome', 0), recipe('Classic Chrome', 2), recipe('Velvia', 0)];
  let n = 0;
  const add = (r, times) => { while (times--) lib.db.prepare('INSERT INTO photos (id, stem, file, size, mtime, warnings, recipe, signature) VALUES (?,?,?,1,1,?,?,?)')
    .run(String(++n), `/f/${n}`, `/f/${n}.RAF`, '[]', JSON.stringify(r), signature(r)); };
  add(a, 3); add(a2, 2); add(b, 1);
  const layout = () => lib.slotList().map((s) => [s.slot, s.signature]);

  lib.fillSlots('/f'); // salta a2 por ser casi igual que a
  assert.deepEqual(layout(), [[1, signature(a)], [2, signature(b)]]);
  lib.setSlot(1, signature(b)); // ya estaba en C2: se intercambian
  assert.deepEqual(layout(), [[1, signature(b)], [2, signature(a)]]);
  lib.setSlot(5, signature(b)); // mover a una posición vacía
  assert.deepEqual(layout(), [[2, signature(a)], [5, signature(b)]]);
  assert.equal(lib.setSlot(3, signature(a2)).find((s) => s.slot === 3).similar, 'Casi igual que C2: solo cambia claridad +2');
  lib.setSlot(2, null);
  assert.deepEqual(layout(), [[3, signature(a2)], [5, signature(b)]]);
  assert.throws(() => lib.setSlot(8, signature(a)));
  assert.throws(() => lib.setSlot(1, 'inventada'));
  assert.equal(layout().length, 2);
});
