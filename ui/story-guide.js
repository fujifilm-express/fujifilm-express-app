// Guía de una historia: lo que Instagram tapa arriba y abajo. Solo se ve al montar; nunca llega al JPEG.
import { make } from './dom.js';
import { tr } from './i18n.js';
const FREE = 0.13; // de alto, en cada extremo

export function storyGuide() {
  const box = make('div', { className: 'covered' });
  box.style.setProperty('--free', `${FREE * 100}%`);
  for (let i = 0; i < 2; i++) {
    const band = make('i');
    band.append(make('span', { textContent: tr('Solo guía') }));
    box.append(band);
  }
  return box;
}
