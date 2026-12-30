import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { TEXTS, SERVER } from '../en.js';
import { english, lang, tr } from '../i18n.js';

const ui = new URL('../', import.meta.url), engine = new URL('../../crates/engine/src/', import.meta.url);
const read = (url) => readFileSync(url, 'utf8');
const scripts = readdirSync(ui).filter((f) => f.endsWith('.js') && !['en.js', 'i18n.js'].includes(f));
const holes = (s) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join();
const SPANISH = /[áéíóúñ¿¡«»]|\b(el|la|los|las|una?|de|del|no|con|sin|para|que|esa?|ese|ya|foto|fotos|cámara|carpeta|elige|escribe|abre)\b/i;

const ACCENT = /[áéíóúñ¿¡«»]/i;
/** Los `tr` de un archivo, y en `loose` lo que está en español sin pasar por él. Un hueco puede llevar dentro llaves, cadenas y otros `tr`. */
function keys(source, loose = []) {
  const out = [];
  const template = (i) => {
    let key = '', n = 0;
    for (; source[i] !== '`'; i++) {
      if (source[i] === '\\') key += source[++i] === 'n' ? '\n' : source[i];
      else if (source[i] === '$' && source[i + 1] === '{') { key += `{${n++}}`; i = code(i + 2); } else key += source[i];
    }
    return [key, i];
  };
  const code = (i) => {
    for (let depth = 0; i < source.length; i++) {
      const c = source[i];
      if (c === '{') depth++;
      else if (c === '}' && depth-- === 0) return i;
      else if (c === "'" || c === '"') {
        const from = i + 1;
        while (source[++i] !== c) if (source[i] === '\\') i++;
        const text = source.slice(from, i).replaceAll('\\n', '\n');
        if (/\btr\($/.test(source.slice(Math.max(0, from - 5), from - 1))) out.push(text); else if (ACCENT.test(text)) loose.push(text);
      } else if (c === '`') { const tagged = /\btr$/.test(source.slice(i - 3, i)), [key, end] = template(i + 1); if (tagged) out.push(key); else if (ACCENT.test(key)) loose.push(key); i = end; }
    }
    return i;
  };
  source = source.replace(/^\s*(\/\/|\/?\*).*$/gm, '').replace(/([(=,]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[a-z]*/g, '$1null');
  code(0);
  return out;
}

test('los textos de la interfaz tienen inglés', () => {
  const all = scripts.flatMap((f) => keys(read(new URL(f, ui))));
  assert.ok(all.length > 600, `solo encuentro ${all.length}`);
  assert.deepEqual([...new Set(all)].filter((k) => !(k in TEXTS)), []);
});
test('los textos de las dos páginas tienen inglés', () => {
  const missing = [];
  for (const page of ['index.html', 'mobile.html']) {
    const html = read(new URL(page, ui)).replace(/<!--.*?-->/gs, '');
    const plain = (s) => s.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&#10;', '\n').replace(/\s+/g, ' ').trim();
    const said = [...html.matchAll(/ (?:title|aria-label|placeholder|alt)="([^"]*)"/g), ...html.matchAll(/>([^<]+)</g)].map((m) => plain(m[1]));
    missing.push(...said.filter((t) => /\p{L}{2}|\bo\b/u.test(t) && !(t in TEXTS) && !/^Classic Chrome Dynamic/.test(t)));
  }
  assert.deepEqual(missing, []);
});
test('no queda español suelto en la interfaz', () => {
  const loose = [];
  for (const f of scripts) keys(read(new URL(f, ui)), loose);
  assert.deepEqual(loose, []);
});
test('los mensajes del motor tienen inglés', () => {
  // Lo que no se enseña: nombres internos, registros y textos que van a otros programas.
  const inner = /^(expresión fija|Sin nombre|%d|La dañada|.*\{SETUP\}$)/, missing = [];
  for (const f of readdirSync(engine, { recursive: true }).filter((f) => f.endsWith('.rs') && !/(xmp|segment)\.rs$/.test(f))) {
    const code = read(new URL(f.replaceAll('\\', '/'), engine)).split(/\n#\[cfg\(test\)\]/)[0].replace(/^\s*\/\/.*$/gm, '');
    for (const [, raw] of code.matchAll(/\b(?:err|Error::new|error|format!|push|Some|ok_or_else|unwrap_or)\(\s*(?:\d+,\s*)?(?:\|\| )?(?:Error::new\(\s*)?"((?:[^"\\]|\\.)*)"/gs)) {
      const text = raw.replace(/\\\n\s*/g, '').replace(/\\"/g, '"');
      let n = 0;
      const key = text.replace(/\{[^{}]*\}/g, () => `{${n++}}`);
      if (/^[A-ZÁÉÍÓÚa-zá-ú{]/.test(key) && /\s/.test(key) && SPANISH.test(key) && !/SELECT |INSERT |UPDATE |DELETE /.test(key) && !inner.test(text) && !(key in SERVER) && !(key in TEXTS)) missing.push(`${f}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});
test('cada traducción usa los mismos huecos', () => {
  for (const [es, en] of Object.entries({ ...TEXTS, ...SERVER })) assert.equal(holes(en), holes(es), es);
});
test('ningún texto se traduce dos veces', () => {
  const lines = read(new URL('en.js', ui)).split(/^export const /m).slice(1).map((part) => [...part.matchAll(/^  (['"`].*?['"`]): /gm)].map((m) => m[1]));
  assert.ok(lines.flat().length > 900);
  for (const all of lines) assert.deepEqual(all.filter((k, i) => all.indexOf(k) !== i), []);
});

test('no quedan traducciones que nadie usa', () => {
  const sources = [...scripts.map((f) => new URL(f, ui)), new URL('index.html', ui), new URL('mobile.html', ui), ...readdirSync(engine, { recursive: true }).filter((f) => f.endsWith('.rs')).map((f) => new URL(f, engine))];
  const all = sources.map(read).join('\n').replace(/\\\n\s*/g, '').replace(/\\n/g, '\n').replace(/\\(['"`])/g, '$1').replace(/\s+/g, ' ');
  const said = (key) => key.split(/\{\d+\}/).every((part) => all.includes(part.replace(/\s+/g, ' ')));
  assert.deepEqual(Object.keys(TEXTS).filter((k) => !said(k)), []); // en SERVER hay nombres que el motor monta por piezas
});

test('en las pruebas la interfaz habla español', () => {
  assert.equal(lang, 'es');
  assert.equal(tr`Quedan ${3} de ${'{0}'}`, 'Quedan 3 de {0}');
});
test('un mensaje montado por el motor se traduce con sus partes', () => {
  assert.equal(english('No encuentro la carpeta de destino: D:\\Fotos'), "I can't find the destination folder: D:\\Fotos");
  assert.equal(english('C3: la cámara ha rechazado un ajuste (2005). La he dejado como estaba.'), "C3: the camera rejected a setting (2005). I've left it as it was.");
  assert.equal(english('Casi igual que C2: solo cambia altas luces +1'), 'Almost the same as C2: only differs in highlights +1');
  assert.equal(english('Casi igual que C2: solo cambia grano débil grande'), 'Almost the same as C2: only differs in grain weak large');
  assert.equal(english('DSCF0001.RAF: ha llegado incompleta'), 'DSCF0001.RAF: arrived incomplete');
  assert.equal(english('Acros+R (ruido −3, grano débil pequeño)'), 'Acros+R (noise −3, grain weak small)');
  assert.equal(english('Access is denied. (os error 5)'), 'Access is denied. (os error 5)');
});
