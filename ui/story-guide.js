// Guía de una historia: lo que Instagram tapa arriba y abajo. Solo se ve al montar; nunca llega al JPEG.
import { tr } from './i18n.js';
const FREE = 0.13; // de alto, en cada extremo

export function storyGuide() {
  const box = Object.assign(document.createElement('div'), { className: 'covered' });
  box.style.setProperty('--free', `${FREE * 100}%`);
  for (let i = 0; i < 2; i++) {
    const band = document.createElement('i');
    band.append(Object.assign(document.createElement('span'), { textContent: tr('Solo guía') }));
    box.append(band);
  }
  return box;
}
