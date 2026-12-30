// Peticiones de la interfaz al motor.
import { localized } from './i18n.js';

const posted = (body) => body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
/** Con `body` envía; sin él, pide. `read` saca lo que se espera de la respuesta. Lo que falla llega como un error con su `status`. */
export async function request(url, body, read = (res) => res.json()) {
  const res = await fetch(url, posted(body)), data = localized(await (res.ok ? read(res) : res.json()));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
