import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildProfile, profileValues, sendProfiles, xrawStatus } from '../src/xraw.js';
import { FIELDS, defaults } from '../public/options.js';

const template = (device = 'X-T4') => `\uFEFF<?xml version="1.0" encoding="utf-8"?>\r
<ConversionProfile application="XRFC" version="1.12.0.0">\r
    <PropertyGroup device="${device}" version="${device}_0100" label="plantilla">\r
        <SerialNumber>ABC123</SerialNumber>\r
        <SourceFileName>DSCF0001.RAF</SourceFileName>\r
        <IOPCode>FF159505</IOPCode>\r
        <ImageSize>L3x2</ImageSize>\r
${['ExposureBias', 'DynamicRange', 'WideDRange', 'FilmSimulation', 'BlackImageTone', 'MonochromaticColor_RG', 'GrainEffect', 'GrainEffectSize', 'ChromeEffect'].map((t) => `        <${t}>x</${t}>\r\n`).join('')}        <ColorChromeBlue/>\r
${['WBShootCond', 'WhiteBalance', 'WBShiftR', 'WBShiftB', 'WBColorTemp', 'HighlightTone', 'ShadowTone', 'Color', 'Sharpness', 'NoisReduction', 'Clarity'].map((t) => `        <${t}>x</${t}>\r\n`).join('')}        <HDR/>\r
    </PropertyGroup>\r
</ConversionProfile>`;
const value = (xml, tag) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
const recipe = { ...defaults(), simulation: 'Classic Negative', dynamicRange: 'DR400', whiteBalance: '5200K', wbRed: 3, wbBlue: -5, highlight: -1.5, shadow: 0.5, color: 4, noiseReduction: -4, grain: 'Strong Large', colorChrome: 'Strong', colorChromeBlue: 'Weak' };

test('perfil: cambia la receta y conserva los datos de la cámara', () => {
  const { xml, notes } = buildProfile(template(), 'Mar & "sol" $1', recipe);
  assert.deepEqual(notes, []);
  const want = { SerialNumber: 'ABC123', IOPCode: 'FF159505', ImageSize: 'L3x2', FilmSimulation: 'ClassicNEGA', DynamicRange: '400', WhiteBalance: 'Temperature', WBColorTemp: '5200K', WBShootCond: 'OFF', WBShiftR: '3', WBShiftB: '-5',
    HighlightTone: '-1.5', ShadowTone: '0.5', Color: '4', NoisReduction: '-4', GrainEffect: 'STRONG', GrainEffectSize: 'LARGE', ChromeEffect: 'STRONG', ColorChromeBlue: 'WEAK' };
  for (const [k, v] of Object.entries(want)) assert.equal(value(xml, k), v, k);
  assert.match(xml, /label="Mar &amp; &quot;sol&quot; \$1"/);
  assert.match(xml, /<SourceFileName\/>/);
  assert.ok(xml.startsWith('\uFEFF') && !/>x</.test(xml));
  assert.throws(() => buildProfile(template().replace('<Clarity>x</Clarity>', ''), 'a', recipe), /Clarity/);
});
test('todas las opciones del editor tienen traducción o se rechazan con motivo', () => {
  for (const f of FIELDS.filter((x) => x.options)) for (const [v] of f.options) {
    if (v === 'Kelvin') continue;
    const make = () => profileValues({ ...defaults(), [f.key]: v });
    if (/^Prioridad/.test(v)) assert.throws(make, /prioridad/); else assert.ok(Object.values(make().values).every((x) => typeof x === 'string' && !/undefined|null/.test(x)), `${f.key} ${v}`);
  }
  const mono = profileValues({ ...defaults(), simulation: 'Acros+R', color: null, monoWarmCool: 2, monoMagentaGreen: -1 });
  assert.deepEqual([mono.values.Color, mono.values.BlackImageTone, mono.notes.length], ['0', '2', 2]);
});
test('escribe solo lo suyo y exige un perfil de la X-T4', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fuji-'));
  process.env.FUJI_XRAW = dir;
  t.after(async () => { delete process.env.FUJI_XRAW; await rm(dir, { recursive: true }); });
  await writeFile(path.join(dir, 'otra.FP1'), template('X-T3'));
  assert.equal((await xrawStatus()).template, null);
  await assert.rejects(sendProfiles([{ name: 'a', settings: recipe }]), /X-T4/);
  await writeFile(path.join(dir, 'mio.FP1'), template());
  assert.equal((await xrawStatus()).template, 'mio.FP1');
  const list = [{ name: 'Verano: 1/2', settings: recipe }, { name: 'Verano−12', settings: recipe }, { name: 'P', settings: { ...recipe, dynamicRange: 'Prioridad Auto' } }];
  for (let i = 0; i < 2; i++) { // repetir actualiza, no duplica
    const r = await sendProfiles(list);
    assert.deepEqual([r.written.length, r.skipped.map((s) => s.name)], [2, ['P']]);
  }
  assert.deepEqual((await readdir(dir)).sort(), ['FujiCompanion_Verano 12.FP1', 'FujiCompanion_Verano-12.FP1', 'mio.FP1', 'otra.FP1']);
  assert.equal(await readFile(path.join(dir, 'mio.FP1'), 'utf8'), template());
  await rm(path.join(dir, 'mio.FP1'));
  assert.match((await xrawStatus()).template, /^FujiCompanion_/);
});
