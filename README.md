<img src="assets/app-icon/logo.svg" width="380" alt="">

# Fujifilm Express

[English](README.en.md)

Aplicación para Windows, Linux y macOS, para fotógrafos que usan una Fujifilm X-T4. Lee la receta de cada foto, organiza la colección y ayuda en la selección, sin modificar nunca los originales.

## Instalar

Descarga `fujifilm-express-<versión>-windows-x64-setup.exe` de la [última versión](https://github.com/fujifilm-express/fujifilm-express-app/releases/latest) y ejecútalo. No pide permisos de administrador y se instala encima de la versión anterior. También hay un `.zip` portable.

Desde la 0.4.0 la app avisa de las versiones nuevas y se actualiza sola cuando lo pides. Al abrirse consulta GitHub, enviando solo su nombre y versión; se puede desactivar en el botón de la versión, arriba a la derecha. La copia portable avisa, pero hay que descargarla a mano.

El ejecutable no lleva firma de Windows: si Windows avisa de «editor desconocido», pulsa **Más información → Ejecutar de todas formas**.

### Linux

En la misma página, según tu sistema (`x64` o `arm64`):

- **Debian 12, Ubuntu 22.04 o posteriores:** `sudo apt install ./fujifilm-express-<versión>-linux-x64.deb`
- **Fedora:** `sudo dnf install ./fujifilm-express-<versión>-linux-x64.rpm`
- **Otros:** descomprime el `.tar.gz` y abre `bin/fujifilm-express`. Necesita GTK 3 y WebKitGTK 4.1.

### macOS (en pruebas)

Abre el `.dmg` y arrastra la app a Aplicaciones. Vale para Apple silicon e Intel, desde macOS 13 con Safari 17 o posterior. No lleva firma de Apple: la primera vez, ve a **Ajustes → Privacidad y seguridad → Abrir igualmente**.

La cámara por cable también funciona en Linux y macOS, **en pruebas**. Si el sistema la está usando (Fotos, Captura de Imagen o el explorador de archivos), la app le pide que la suelte. Con el `.tar.gz` de Linux hay que copiar antes `lib/udev/rules.d/70-fujifilm-express.rules` a `/etc/udev/rules.d` y volver a conectarla. En los dos, la app avisa de las versiones nuevas, pero se instalan a mano.

### Tus datos

Antes se llamaba Fuji Companion. Al instalarla encima, conserva tu biblioteca y cambia la carpeta y los accesos directos.

La biblioteca (estrellas, álbumes, etiquetas, recetas y retoques) está en `%LOCALAPPDATA%\Fujifilm Express` (Windows), `~/.local/share/fujifilm-express` (Linux) o `~/Library/Application Support/Fujifilm Express` (macOS). No se borra al desinstalar.

La app guarda una copia al día en la carpeta `backups`, y antes de estrenar versión. Conserva las 14 últimas y una por mes. En **Copias de seguridad**, dentro del menú de la carpeta, se puede volver a una y elegir otra carpeta donde guardarlas también. Si la biblioteca se daña, la app vuelve sola a la última copia buena. Las fotos no van en estas copias.

## Qué hace

La app está en español y en inglés. Usa el idioma del sistema, y se cambia en el botón de la versión, arriba a la derecha; en el móvil, en **Filtros**.

La cabecera sigue el orden del trabajo: **Importar**, **Biblioteca** (ver, elegir y organizar), **Retocar**, **Montar** (una foto con marco o un layout) y **Exportar**. Las fotos que marques pasan contigo de un paso a otro. **Cámara** queda aparte, con lo que configura la Fujifilm: recetas, C1–C7, recetas por USB y X RAW Studio. Los bordes de los paneles se arrastran para darles más o menos sitio. Las miniaturas de la Biblioteca se agrandan o se encogen con su control, con `Ctrl` y la rueda o con `+` y `-`. La tecla `?` enseña los atajos de la pantalla en la que estás.

- **Recetas:** agrupa las fotos por sus ajustes de cámara. Se pueden crear a mano o pegando el texto de una web en inglés, y las fotos hechas con ellos se asignan solas.
  - La receta sale de los datos propios de Fuji, que muchos editores eliminan al exportar.
  - Si solo cambia un rango dinámico que el ISO no permitía (DR200 pide ISO 320 y DR400, ISO 640), la foto se agrupa con su receta.
- **Selección:** puntuación con el teclado (`1`–`5`, `0`, `X`), que puede pasar sola a la siguiente foto y deshacerse con `Ctrl+Z`. Las fotos seguidas, con 3 segundos o menos entre una y otra, se agrupan en una serie: `Q` se queda con la que miras y descarta las demás sin estrellas. `C` compara la serie, con hasta seis fotos juntas y ampliadas en el mismo punto. Un clic o `Z` amplía al 100 % para ver el enfoque. **Guardar XMP** escribe junto al RAF las estrellas y, como palabras clave, las etiquetas y la receta. Si el XMP ya existe, conserva lo demás y queda una copia `.xmp_original`. Las fotos que solo tienen JPEG no se exportan a XMP.
- **Colección:** a la izquierda, tus fotos por año, mes y día, los álbumes normales y automáticos, las recetas, las etiquetas y los filtros, cada uno con sus fotos; `Mayús` y clic coge varias fechas seguidas. También hay buscador (`Ctrl+F`) y calendario. Si mueves una foto dentro de la carpeta abierta, conserva sus datos. La carpeta puede estar en un disco externo o en red: si no está conectado, se ve lo que la app ya conocía.
- **Versiones de una receta:** las que comparten nombre cuentan como una sola en la galería y los filtros. La ficha de cada receta enseña qué ajustes cambian entre versiones y permite unirlas o separarlas.
- **C1–C7:** reparte recetas entre las siete posiciones y genera una ficha para copiarlas a mano, o las trae y las escribe en la cámara por USB, todo en la misma pantalla.
- **Puntuar varias a la vez:** marca fotos en la Biblioteca y pulsa de `1` a `5`, `0` para quitar la puntuación o `X` para descartar. `Ctrl+A` marca todas las que se ven y `Ctrl+Z` deshace.
- **Comparar:** de 2 a 6 fotos marcadas en la Biblioteca, o las de una serie, una al lado de otra y ampliadas en el mismo punto. Se puntúan y se descartan ahí mismo.
- **RAF y JPEG:** los dos archivos de un disparo son una sola foto. Se ve, se retoca y se exporta el JPEG de la cámara, que tiene toda la resolución; al editor se envía el RAF. Si solo hay RAF, se ve el JPEG que lleva dentro y se retoca y se exporta desde el RAF. Los layouts enseñan de entrada las fotos con JPEG y las que solo tienen RAF pero ya están retocadas. Cada foto indica si es RAF+JPG, RAF o JPG, y se puede filtrar por ello. Los JPEG revelados en el menú de la cámara salen junto a su RAF.
- **Retoque ligero:** luz (con ajuste automático), curva de tonos, color (con cuentagotas de blancos), cada color por separado, claridad, nitidez, ruido, quitar la bruma de lo lejano, desenfoque, neblina en las luces, doble exposición con otra foto, viñeta, grano, corrector de manchas, enderezar, corregir la perspectiva, girar, voltear y recortar, con exportación a JPEG. Con capas a las que se suman o restan zonas, que se dibujan sobre la foto y se ordenan arrastrando (sujeto, cielo o el objeto que señales, que encuentra sola y sin conexión, degradado, radial, pincel o la foto entera, para todos los tonos o solo los que elijas, de sombras a luces) se ajusta una parte de la foto. Un retoque se puede guardar como estilo y aplicar a muchas fotos a la vez: el sujeto y el cielo se buscan en cada una. Las capas se nombran, se ocultan, se duplican y se atenúan por separado, y cada una tiene los mismos ajustes que la foto entera, salvo la bruma, la viñeta y el grano. Se puede ampliar para trabajar un detalle y pasar de una foto a otra sin salir. Trabaja sobre el JPEG que la cámara incrusta en el RAF, no sobre los datos RAW. Una línea que se arrastra sobre la foto compara el antes y el después (`Y`).
- **Partir del RAW:** en las fotos con RAF, **RAW** (lo que viene puesto) revela el original con el mismo color que el JPEG de la cámara y recupera más luces y sombras. Lo que el sensor quemó se reconstruye con lo que hay alrededor. El detalle fino y el ruido se calculan con unos filtros calibrados para el sensor X-Trans de la X-T4. Exposición, altas luces, sombras, temperatura y matiz se calculan sobre el sensor, en toda la foto y en cada capa; nitidez, ruido y bruma, también, en toda la foto: la app mide el ruido de cada una y no lo confunde con el detalle; el resto del retoque no cambia. El RAF no se toca. Una foto que solo tiene RAF se exporta a tamaño completo aunque no la retoques; si no se puede revelar, sale del JPEG que lleva dentro, más pequeño.
- **Lienzos para redes:** coloca de una a cuatro fotos en el tamaño de un post o una historia de Instagram, con marco, separación y fondo blanco, negro, de color o con la propia foto difuminada. También prepara varios lienzos de una vez. El mismo lienzo se guarda de una vez en varios formatos, por ejemplo como post y como historia.
- **Exportar:** para las redes, a la medida de cada una y con un punto de nitidez; para imprimir, en el papel que elijas a 300 ppp, entera, con marco blanco o llenándolo; o al tamaño original. Avisa si Instagram va a recortar una vertical o si a una foto le falta resolución para ese papel.
- **Borrar:** con `Supr` o la papelera, una foto, las elegidas o todas las descartadas. Su RAF, su JPG y su XMP van a la papelera del sistema; si los restauras, vuelven con sus estrellas y su retoque.
- **Ya exportadas:** cada foto recuerda cuándo salió, sola o en un lienzo o layout. Filtra las que faltan y guarda ese filtro como álbum, por ejemplo «4 estrellas sin exportar».
- **Texto para publicar:** la receta y los datos de la toma, escritos y listos para pegar en Instagram, con tus etiquetas al final. También en las exportadas del móvil.
- **Layouts:** compón un carrusel o una historia de hasta 20 páginas. Marca fotos en la galería y saldrán ya colocadas, una por página, pon marcos con plantillas o a mano, busca más fotos de tu biblioteca por día, formato, puntuación o álbum y arrástralas a ellos, deja que una foto siga en la página siguiente o monta un collage que ocupe dos o tres páginas y añade textos y expórtalo: cada layout sale en su propia carpeta, con las páginas numeradas, y al exportarlo otra vez se sustituyen. Las fotos se intercambian entre marcos y las páginas se reordenan y duplican. Cada foto se puede retocar sin salir del layout, y un estilo se aplica a todas a la vez. Los marcos y textos de una página se pueden guardar como plantilla propia. La vista previa las pasa una a una, como al publicarlas. Se guardan solos en la biblioteca y también se pueden crear y editar desde el móvil.
- **Lightroom Classic y Capture One:** envía las fotos elegidas al editor, guardando antes el XMP si quieres. Si indicas la carpeta donde exporta el editor, sus JPEG aparecen solos en la galería con la receta de su original, listos para lienzos.
  - **Versiones juntas:** lo que devuelve el editor y lo que se revela en la cámara queda en la galería detrás de su original, y al abrir la foto en grande se pasa de una versión a otra. Una editada encuentra su original por la hora de la toma y el principio del nombre: si el editor cambia alguno de los dos, sale suelta.
  - Son complementarios: aquí se elige, se etiqueta y se resuelve lo rápido; el revelado serio se hace en el editor.
- **Recetas en la cámara:** lee C1–C7 por USB, trae a la biblioteca las recetas que no tengas, las compara con tu tabla y escribe las que elijas. Solo escribe en una X-T4 con firmware 2.12, el único comprobado. Antes guarda una copia de las siete posiciones, después relee todo y, si algo no coincide, intenta deshacerlo y lo avisa. El protocolo no es oficial: los códigos salen de la documentación de [FujiKit](https://github.com/maam00/fujikit) (MIT). Necesita el modo **USB RAW CONV./BACKUP RESTORE**.
- **Importar fotos:** desde un lector o con la cámara por cable, encendida y en modo **USB CARD READER**. La app la detecta sola, y puedes seguir trabajando mientras copia. Copia RAF y JPEG a `AAAA/AAAA-MM-DD` por fecha de captura, con segunda copia opcional. Relee y compara cada copia (SHA-256), no escribe en la tarjeta, no pisa archivos y no copia vídeos. Dice cuánto falta, no deja que el equipo se suspenda a mitad y, al acabar, enseña solo lo recién importado. Lo que ya importaste no se vuelve a copiar, aunque lo borres o cambies de destino, salvo que lo pidas.
- **Revelar en la cámara:** envía un RAF a la cámara por USB y ella lo revela con otra simulación, otra receta u otros ajustes: exposición, rango dinámico, luces, sombras, balance de blancos, color y detalle. **Antes** pone una línea entre la original y el revelado. Cada versión queda abajo para compararla, y la que te guste se guarda como JPEG aparte y entra en la biblioteca junto a su original. No hace falta X RAW Studio. Usa el mismo modo USB, solo admite RAF del modelo conectado y sigue los protocolos documentados por FujiKit y [FilmKit](https://github.com/eggricesoy/filmkit) (MIT). El cambio de simulación está comprobado con una X-T4; los demás ajustes, **solo con una cámara simulada**: si la cámara responde de otra forma, la app no cambia nada y ofrece un informe para copiarlo.
- **Móvil:** galería con las series agrupadas, puntuación, álbumes, lienzos para redes, layouts, C1–C7 y recetas desde el navegador del móvil, en tu wifi. También aplica los estilos que guardes en el ordenador, viendo antes cómo queda la foto con cada uno. Lo que exportas en el ordenador sale en **Exportadas**, para guardarlo en el teléfono y publicarlo. Está apagado al arrancar y cada móvil se empareja con un código. La conexión no va cifrada: solo para redes de confianza.
- **Probar en X RAW Studio:** guarda tus recetas como perfiles de FUJIFILM X RAW STUDIO, que revela el RAF con la X-T4 por USB. Necesita un perfil creado antes con ese programa y solo escribe archivos `FujifilmExpress_*.FP1`.

## Desarrollo

Necesitas [rustup](https://rustup.rs), que instala la versión de Rust del proyecto, y, para las pruebas de la interfaz, Node 22 o posterior. No hay paquetes de npm.

```sh
cargo test                 # motor, en cualquier sistema
(cd ui && node --test)     # interfaz
FUJI_DATA=/ruta/de/prueba cargo run --example server   # interfaz en http://localhost:4170
```

En Linux, con `libwebkit2gtk-4.1-dev` y `libgtk-3-dev`, `packaging/linux/package.sh` deja los paquetes en `dist/release`. En macOS, `packaging/macos/package.sh` deja el `.dmg`.

En Windows, con las Build Tools de Visual Studio:

```powershell
cargo run -p fujifilm-express              # la aplicación
pwsh packaging/windows/package.ps1         # instalador y portable en dist\release (necesita NSIS)
```

GitHub Actions compila y publica las versiones: consulta [AGENTS.md](AGENTS.md), que recoge también la estructura y las normas del proyecto.

Este programa se basa en parte en el trabajo del Independent JPEG Group. Los RAF se leen con `craft-raw` y `craft-develop`, de [LightCraft](https://github.com/storytold/craft-libs) (MIT o Apache-2.0). Los textos de los layouts usan fuentes de [Google Fonts](https://github.com/google/fonts) sin modificar (Poppins, Archivo Black, Bebas Neue, DM Serif Display, Courier Prime y Caveat Brush), con licencia OFL: está junto a cada una en `ui/fonts`. Las letras del logotipo son trazos de [Chakra Petch](https://github.com/google/fonts/tree/main/ofl/chakrapetch), también OFL. La selección del sujeto y del cielo usa dos modelos [U²-Net](https://github.com/xuebinqin/U-2-Net), con licencias Apache 2.0 y MIT, y la de objetos, [EfficientSAM](https://github.com/yformer/EfficientSAM), con licencia Apache 2.0: su origen está en `assets/models`. No tiene relación con FUJIFILM Corporation.
