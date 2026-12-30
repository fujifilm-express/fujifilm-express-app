// Idioma de la interfaz. El texto en español es la clave; `en.js` lleva el inglés.
import { TEXTS, SERVER } from './en.js';

const page = typeof document !== 'undefined';
const system = page ? navigator.language : 'es'; // las pruebas corren sin página
const saved = page ? localStorage.getItem('lang') : null;
export const lang = saved === 'es' || saved === 'en' ? saved : /^es\b/i.test(system) ? 'es' : 'en';
/** Para fechas y números. */
export const locale = lang === 'es' ? 'es' : /^en\b/i.test(system) ? system : 'en-GB';

const fill = (text, values) => text.replace(/\{(\d+)\}/g, (_, i) => values[i]);
/** tr`Quedan ${n} fotos` o tr('Guardar'). */
export function tr(text, ...values) {
  const key = typeof text === 'string' ? text : text.reduce((all, part, i) => `${all}{${i - 1}}${part}`);
  return fill(lang === 'es' ? key : TEXTS[key] ?? key, values);
}

/** «1 foto», «2 fotos»: con el número escrito como en su idioma. */
export const plural = (n, one, many) => `${n.toLocaleString(locale)} ${n === 1 ? one : many}`;
export const photoCount = (n) => plural(n, tr('foto'), tr('fotos'));

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = Object.entries(SERVER).filter(([k]) => k.includes('{0}'))
  .sort(([a], [b]) => b.replace(/\{\d\}/g, '').length - a.replace(/\{\d\}/g, '').length)
  .map(([k, v]) => [new RegExp(`^${k.split(/\{\d\}/).map(escaped).join('(.*?)')}$`, 's'), v]);
/** Traduce un mensaje ya montado por el motor, con sus partes. */
export function english(text) {
  const exact = SERVER[text] ?? TEXTS[text];
  if (exact !== undefined) return exact;
  for (const [re, to] of PATTERNS) {
    const m = text.match(re);
    if (m) return fill(to, m.slice(1).map(english));
  }
  return text.includes(', ') ? text.split(', ').map(english).join(', ') : text;
}
const fromServer = (text) => (lang === 'es' || typeof text !== 'string' ? text : english(text));

const SPOKEN = new Set(['error', 'errors', 'warnings', 'notes', 'problem', 'notice', 'reason', 'refusal', 'similar']);
/** Traduce los textos para el usuario que lleva una respuesta del motor. Los datos no se tocan. */
export function localized(data) {
  if (lang === 'es' || !data || typeof data !== 'object') return data;
  if (data.named === false) data.name = english(data.name); // lleva sus ajustes en palabras
  for (const [k, v] of Object.entries(data)) {
    if (!SPOKEN.has(k)) localized(v);
    else data[k] = Array.isArray(v) ? v.map(fromServer) : fromServer(v);
  }
  return data;
}

const SAID = ['title', 'aria-label', 'placeholder', 'alt'];
function translatePage() {
  document.documentElement.lang = lang;
  if (lang === 'es') return;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode, key = node.data.trim().replace(/\s+/g, ' ');
    if (key in TEXTS) node.data = node.data.replace(/\S[\s\S]*\S|\S/, () => TEXTS[key]);
  }
  for (const name of SAID) for (const e of document.querySelectorAll(`[${name}]`)) e.setAttribute(name, tr(e.getAttribute(name)));
}
/** El desplegable de idioma. Al cambiarlo se vuelve a cargar la página. */
export function setupLanguage(select) {
  select.replaceChildren(new Option('Español', 'es'), new Option('English', 'en'));
  select.value = lang;
  select.onchange = () => { localStorage.setItem('lang', select.value); location.reload(); };
}
if (page) translatePage();
