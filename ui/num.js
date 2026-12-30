// Cuentas que comparten la vista previa, los lienzos y los layouts. Sin nada de la página: también las usa `retouch-worker.js`.

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
/** Paso suave de 0 a 1. */
export const smooth = (t) => { const v = clamp(t, 0, 1); return v * v * (3 - 2 * v); };
