# Fuji Companion

## Aplicación para Windows

`desktop/` contiene la aplicación instalable: motor en Rust (`desktop/core`) y ventana con Tauri (`desktop/app`). La interfaz es la misma de `public/`.

- Compilar desde WSL: `desktop/scripts/windows.sh`. Necesita Rust con el destino `x86_64-pc-windows-msvc`, Visual Studio Build Tools con el SDK de Windows y `makensis`. El instalador queda en `desktop/dist/`.
- Pruebas del motor: `cd desktop && cargo test`.
- Interfaz en un navegador: `cd desktop && FUJI_DATA=/ruta/de/prueba cargo run --example server`.
- Trasladar la biblioteca de la versión de WSL: `node desktop/scripts/trasladar.mjs`.
- La biblioteca está en `%LOCALAPPDATA%\Fuji Companion` y no se borra al desinstalar.

La versión original en Node (`src/`, `npm start`) se conserva hasta dar por buena la nueva; lo que sigue describe las funciones de ambas.

Galería web local para fotos de Fujifilm: lee la receta de cada foto, agrupa por look y permite seleccionar con el teclado.

    npm install
    npm start        # http://localhost:4170

- Requiere Node 22 o posterior y Perl (exiftool). Acepta rutas de Windows desde WSL.
- Los RAF y JPEG solo se leen. Las puntuaciones se guardan en la app y pasan a `NOMBRE.xmp` al pulsar **Guardar en XMP**. Si el XMP ya existe, solo cambia la puntuación y queda una copia `.xmp_original`.
- Descartar equivale a `Rating = -1`. Las fotos que solo tienen JPEG no se exportan a XMP.
- La receta sale de los datos propios de Fuji, que muchos editores eliminan al exportar.
- **Nueva receta** guarda una receta escrita a mano o pegada de una web en inglés. Las fotos hechas con esos mismos ajustes se le asignan solas.
- Si una foto coincide con una receta salvo por un rango dinámico menor, y su ISO no permite el de la receta (DR200 pide ISO 320 y DR400 ISO 640), se agrupa con ella.
- **Planificar C1–C7** reparte tus recetas entre las siete posiciones y genera una ficha para copiarlas a mano en la cámara (imprimir, PDF o texto). La app no escribe en la cámara.
- **Estadísticas** resume la carpeta abierta: recetas, objetivos, apertura, velocidad, ISO, hora y mes. Tiene sus propios filtros, aparte de los de la galería.
- **Colección:** la galería se agrupa por día, con calendario, buscador, álbumes y etiquetas. Un álbum automático guarda un filtro y se actualiza solo.
  - Álbumes y etiquetas viven en la base de datos: los archivos no se mueven. Si mueves una foto dentro de la carpeta abierta, conserva sus datos.
- **Retocar:** luz, color, enderezar, girar y recortar. Son ajustes guardados en la base de datos; el original no cambia. **Exportar JPEG** crea una copia con el retoque y los datos de la toma.
  - Trabaja sobre el JPEG que la cámara incrusta en el RAF (con tu receta aplicada), no sobre los datos RAW.
- **Móvil** abre una versión para el móvil dentro de tu wifi: galería, calendario, puntuación, etiquetas, álbumes, C1–C7 y recetas.
  - Está apagado al arrancar. Cada móvil se empareja con un código de un solo uso y se puede olvidar desde el ordenador.
  - Usa un puerto aparte (`PORT` + 1) que solo ofrece esas funciones. En WSL, Windows lo reenvía desde `PORT` + 2; la app muestra los comandos.
  - La conexión es HTTP sin cifrar: solo para redes de confianza.
- **Probar en la cámara** escribe tus recetas como perfiles `.FP1` de FUJIFILM X RAW STUDIO, que revela el RAF con la X-T4 conectada por USB. Necesita un perfil creado antes con ese programa, del que toma los datos de la cámara. La app no se comunica con la cámara.
  - Solo escribe archivos `FujiCompanion_*.FP1`. La carpeta se puede fijar con `FUJI_XRAW`.
- **Importar tarjeta** copia RAF y JPEG a `AAAA/AAAA-MM-DD` por fecha de captura, con segunda copia opcional. Cada copia se relee y se compara (SHA-256) antes de darle su nombre. No escribe en la tarjeta, no pisa archivos y no copia vídeos.
  - Recuerda lo importado: lo que borres después no se vuelve a copiar.
  - En WSL hay que montar la tarjeta: `sudo mkdir -p /mnt/e && sudo mount -t drvfs E: /mnt/e`. La cámara conectada por USB no aparece como unidad: hace falta un lector.
- Base de datos y vistas previas: `~/.local/share/fuji-companion` (se cambia con `FUJI_DATA`). El puerto se cambia con `PORT`.

Pruebas: `npm test`
