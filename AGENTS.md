# Normas para quien trabaje en Fujifilm Express

Adaptadas de las de [Rewind OS](https://github.com/rewind-os/rewind-os-app). El código y los textos van en español; los identificadores, en inglés.

## Estructura

Una capa no puede depender de otra superior.

| Carpeta | Contenido |
|---|---|
| `crates/engine` | Todo lo que hace la app: biblioteca, recetas, EXIF, retoque, importación, móvil y rutas (`api.rs`). Sin ventana, se prueba en cualquier sistema |
| `apps/fujifilm-express` | La ventana (Tauri), en Windows, Linux y macOS. Solo conecta el motor con el sistema |
| `ui` | Interfaz del ordenador y del móvil: HTML, CSS y JavaScript sin dependencias ni compilación |
| `assets/app-icon` | Icono y logotipo |
| `assets/models` | Modelos que buscan el sujeto y el cielo, con su origen y licencia |
| `assets/sensor` | Pesos para reconstruir el sensor X-Trans y cómo se calibran |
| `packaging` | Un `package` por sistema: instalador de Windows (NSIS), `.deb`, `.rpm` y `.tar.gz` de Linux y `.dmg` de macOS |

La ventana pide todo por el protocolo `fuji://`, sin abrir puertos. Lo único que escucha en la red es `mobile.rs`, apagado al arrancar.

## Reglas

1. **Los originales no se tocan.** RAF y JPEG se abren solo para leer. Junto a ellos solo se escribe el `.xmp`, y solo cuando lo pide el usuario. La única excepción es borrar una foto: lo pide el usuario, lo confirma y sus archivos van a la papelera del sistema (`paths::recycle`), nunca se borran para siempre. Las pruebas de borrado usan solo archivos que ellas mismas crean.
2. Nada pisa un archivo que ya exista: ni la importación ni las exportaciones. Se escribe en un temporal y se renombra. La única excepción es exportar otra vez un layout: sustituye los JPEG que ese mismo layout dejó en su carpeta (`layout_files`), y ninguno más.
3. Una copia de la tarjeta no se da por buena sin releerla y compararla.
4. La **firma de una receta** (`recipe::signature`) es la clave en las bibliotecas de los usuarios: su formato no puede cambiar.
5. Los cambios en la base de datos deben abrir bibliotecas anteriores sin perder datos.
6. El móvil solo llega a las rutas de `App::phone`. Una ruta nueva que abra carpetas o programas, o que escriba archivos en el ordenador, no va ahí. Los lienzos (`/canvas`) y los layouts (`/layout`) solo envían el JPEG al móvil. Lo exportado (`/export`) se pide por su número: el móvil nunca da una ruta.
7. Un archivo nuevo de `ui/` hay que añadirlo a `DESKTOP` o `PHONE` en `api.rs`: va dentro del ejecutable.
8. El retoque se calcula dos veces: `ui/develop.js` para la vista previa y `develop.rs` para exportar, con sus máscaras (`ui/masks.js` y `masks.rs`, y los tonos de cada capa, en `ui/tone-soft.js` y `soft.rs`). Si cambia uno, cambia el otro, y los casos de `ui/tests/fixtures`.
   Lo mismo vale para los lienzos (`ui/canvas.js` y `canvas.rs`) y los layouts (`ui/layout.js` y `layout.rs`), con sus textos (`ui/layout-text.js` y `text.rs`).
9. El código que no es de prueba no usa `unwrap`, `expect` ni `panic!`. `unsafe` solo para las llamadas al sistema de `paths.rs`, `desktop.rs` y `wpd.rs`.
10. Lo que falla o se omite se cuenta al usuario; nunca se presenta como hecho.
11. Una dependencia nueva debe tener una licencia aceptada en `deny.toml`.
12. Ni datos personales ni rutas de nadie en el código, las pruebas o los registros.
13. Hasta la 0.6 la app se llamaba Fuji Companion. Conservan ese nombre, y no se pueden cambiar sin más, el `identifier` de Tauri (de él cuelgan las preferencias de la interfaz) y el comentario de la firma, el único que aceptan las versiones hasta la 0.31.0. Las 0.4 a 0.6 ya no se actualizan solas: hay que instalar a mano.
14. En la cámara solo escriben `presets.rs` y `darkroom.rs`. `presets.rs` cambia C1–C7, con el modelo y el firmware de su lista, después de guardar una copia y releyendo cada posición. Un firmware nuevo se añade cuando alguien lo haya comprobado con una cámara real. Los códigos salen de FujiKit (MIT); no se copia código de proyectos con otra licencia. `darkroom.rs` revela un RAF en su memoria: solo cambia ajustes de un perfil que coincide con la foto, borra únicamente el resultado que ha creado y, si algo no cuadra, para y lo cuenta.
15. **Todo lo nuevo es para Windows, Linux y macOS.** Se diseña para los tres desde el principio y se comprueba en los tres. Si algo aún no puede estar en uno, no se enseña ahí, se cuenta al usuario y se apunta en `ROADMAP.md`.

## Sistemas

- **En el motor**, lo que cambia fuera de Windows (papelera, tarjetas, idioma, suspensión) está en `desktop.rs`, y se usa siempre a través de `paths.rs`. La cámara por cable es `wpd.rs` en Windows, y `ptp.rs` (lo que se dicen) con `usb.rs` (el cable) en los demás.
- **En la interfaz**, lo que no existe en todos los sistemas lleva `data-only="windows macos"`.
- **La barra de la ventana** es de la app en Windows y Linux. En macOS quedan los botones del sistema, a la izquierda, y `.framed.mac` les deja sitio.
- Los textos hablan del sistema o de la papelera, no de Windows, salvo que algo solo pase ahí.

## Idiomas

La app habla español e inglés. El texto en español es la clave, y el inglés está en `ui/en.js`:

- **En JavaScript**, todo texto para el usuario va en `tr('Guardar')` o ``tr`Quedan ${n} fotos` ``, y los números y fechas usan `locale`.
- **En el HTML** se escribe en español; `i18n.js` lo cambia al abrir la página.
- **Los mensajes del motor** se escriben en español y los traduce la interfaz, con `SERVER`, si llegan en un campo de `SPOKEN` (`i18n.js`).
- **Los datos no se traducen:** los valores de una receta, los identificadores y lo que se guarda son iguales en los dos idiomas.
- `ui/tests/i18n.test.js` falla si falta una traducción.

## Piezas de la interfaz

Lo que usan varias pantallas se escribe una vez y se importa; `ui/tests/shared.test.js` falla si alguien lo repite:

- **`dom.js`:** `$`, `el`, `make`, `button` y `svg` para crear elementos, `src` para la imagen de una foto, `follow` para seguir al puntero hasta que se suelta y `guarded` para que lo que falle se cuente en su sitio.
- **`num.js`:** `clamp` y `smooth`. Sin página, porque también corre en `retouch-worker.js`.
- **`net.js`:** `request`, la única forma de pedir algo al motor. Cada pantalla lo recibe como `api`.
- **`i18n.js`:** `tr`, `locale`, `plural` y `photoCount`.
- **`filter.js`:** cómo se escribe lo de una foto: fecha, hora, estrellas, formatos y versión.

Un archivo se ocupa de una cosa y exporta un `setup…` que recibe lo que necesita. `app.js` y `mobile.js` solo conectan las pantallas: lo que crezca dentro de ellos sale a su propio archivo. Las del móvil están en `mobile-*.js`.

## Piezas del motor

- **`maths.rs`:** `js_round`, `smooth` y `limited` (un número de la interfaz dentro de sus límites). Es la pareja de `ui/num.js`.
- **`rgb.rs`:** la imagen: leer el JPEG, girar, recortar, cambiar de tamaño y guardar. El retoque está en `develop.rs`.
- **`raw.rs`:** el RAF. Aprende el color del JPEG de la cámara y calcula sobre el sensor los ajustes de `LIGHT`, los mismos de `ui/raw-view.js`; lo que sale entra en `develop.rs` en lugar del JPEG. Solo está en el motor: la pantalla le pide la foto (`/raw`). La luz de las capas está en `raw_layers.rs`; `after` y `afterRaw` (`ui/raw-view.js`) dejan lo que queda por hacer y deben coincidir.
- **`raw_look.rs`:** cómo se aprende el color del JPEG de la cámara. **`preset_codes.rs`:** los códigos de C1–C7; no habla con la cámara.
- **`util.rs`:** `lock`, `sha`, `write_atomic` y otras piezas de archivos.
- **Rutas (`api.rs`):** `Response::data` y `Response::jpeg` para lo que no es JSON. Una función que falla devuelve `Result`; el mensaje llega solo a la interfaz.

## Estilos

`ui/base.css` es la base del ordenador y del móvil; cada pantalla solo coloca sus piezas. Para una función nueva:

- **Valores:** colores, letra (`--f1` a `--f6`), radios (`--r1` a `--r3`), separaciones (`--s1` a `--s5`) y alto de los controles salen de las variables de `:root`. El móvil las agranda en `mobile.css`. `ui/tests/styles.test.js` falla si hay un valor suelto.
- **Botones:** `.main` para la acción principal (una por pantalla o diálogo), `.quiet` para las secundarias, `data-icon` con `aria-label` para los de icono y `.compact` en sitios estrechos. Lo elegido va en `aria-pressed`.
- **Campos:** `label` con el texto encima; `.check` para casillas, `.slider` para controles, `.with` para un campo con botón y `.two` para dos en una fila.
- **Pantallas:** `.page` con su `.bar` (título a la izquierda, acciones a la derecha) y `.block` para agrupar.
- **Diálogos:** `.modal` (`.wide` o `.table` si necesita más ancho), con `.bar` arriba, su ✕ a la derecha y `.foot` abajo. Para preguntar algo, `askText` y `sure` (`ui/ask.js`), nunca `prompt` ni `confirm`: el botón dice lo que va a pasar.
- **Paneles:** el ancho sale de una variable y el borde se arrastra con `split` (`ui/split.js`). El tamaño se recuerda, aparte en las pantallas muy anchas.
- **Pasos:** la cabecera sigue el flujo (Importar, Biblioteca, Retocar, Montar, Exportar) y Cámara va aparte. Cada paso es una pestaña con icono y texto; Importar abre una ventana sobre el paso en el que se esté, y la copia sigue aunque se cierre. Una función nueva entra en el paso que le toque. Las fotos de cada paso salen de `chosen()` (`ui/app.js`) y se enseñan con `drawChosen`; cada paso se prepara en `STEPS`.
- **Barra de la ventana:** es de la app (`ui/window-bar.js`), sin la de Windows. Se arrastra desde lo que quede libre de la cabecera o de `.topbar`, y sus tres botones ocupan `--win` a la derecha: ahí no va nada.
- **Atajos:** los de cada pantalla están en `SCREENS` (`ui/shortcuts.js`) y se ven con `?` o con un botón `data-shortcuts`. Uno nuevo se apunta ahí.
- **Pantallas completas:** `.topbar` arriba, con `.leave` («Volver») como primer botón. La salida está siempre en el mismo punto y vuelve un solo paso. En el móvil, todos los diálogos llevan `.leave` a la izquierda.

## Comprobaciones

```sh
cargo fmt --all --check
cargo clippy -p fuji-engine --all-targets -- -D warnings
cargo test
(cd ui && node --test)
cargo deny check licenses bans sources
```

La ventana se compila y se comprueba en cada sistema (`cargo clippy --workspace`), en local o en la CI.
No se borra ni se debilita una prueba para que pase.

## Cambios y versiones

- Ramas: `feature/`, `bugfix/`, `refactor/`, `docs/`, `test/` o `chore/`. Un pull request por cambio.
- La versión vive solo en `[workspace.package]` de `Cargo.toml`. Un sufijo (`0.4.0-rc.1`) la publica como preliminar.
- Para publicar: sube la versión en `main` y lleva `main` a la rama `release` (`git push origin main:release`). `release.yml` compila, prueba el instalador y crea la release `v<versión>` con los paquetes de cada sistema y las sumas firmadas.
- `SHA256SUMS.txt` va firmado con minisign, y la app solo instala lo que valida `packaging/minisign.pub`. La clave secreta está en el secreto `MINISIGN_SECRET_KEY` del repositorio y en la copia de quien mantiene el proyecto. Si se pierde, las apps instaladas no podrán actualizarse solas; para cambiarla, publica antes una versión con la clave pública nueva, firmada con la antigua.
- Publicar no se deshace con otro commit: pregunta antes de llevar nada a `release`.
- Los pull requests que tocan `packaging/` o `release.yml` hacen un ensayo, sin publicar.
