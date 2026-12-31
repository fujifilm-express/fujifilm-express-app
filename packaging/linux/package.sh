#!/usr/bin/env bash
# Compila y empaqueta Fujifilm Express para Linux. Adaptado del de Rewind OS.
#
# Deja en dist/release:
#   fujifilm-express-<versión>-linux-<arq>.deb      Debian 12, Ubuntu 22.04 o posteriores
#   fujifilm-express-<versión>-linux-<arq>.rpm      Fedora y compatibles, si está rpmbuild
#   fujifilm-express-<versión>-linux-<arq>.tar.gz   se descomprime donde se quiera: bin/fujifilm-express
#
# Necesita Rust y las librerías de desarrollo de GTK 3 y WebKitGTK 4.1.
#   packaging/linux/package.sh [--skip-build] [--skip-smoke]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; cd "$ROOT"
BUILD=1 SMOKE=1
for a in "$@"; do case "$a" in --skip-build) BUILD=0 ;; --skip-smoke) SMOKE=0 ;; *) echo "No conozco $a" >&2; exit 2 ;; esac; done
fail() { echo "error: $1" >&2; exit 1; }

VERSION="$(awk '/^\[workspace.package\]/{p=1;next} /^\[/{p=0} p && /^version *=/{gsub(/.*= *"|".*/,""); print; exit}' Cargo.toml)"
[ -n "$VERSION" ] || fail "no encuentro la versión en Cargo.toml"
case "$(uname -m)" in
  x86_64) ARCH=x64 DEB_ARCH=amd64 ;;
  aarch64 | arm64) ARCH=arm64 DEB_ARCH=arm64 ;;
  *) fail "arquitectura sin preparar: $(uname -m)" ;;
esac
ID=fujifilm-express
NAME="$ID-$VERSION-linux-$ARCH"
DIST="$ROOT/dist/release"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}"
# Una carpeta nueva cada vez: así no hay que vaciar la anterior.
mkdir -p "$DIST" "$TARGET_DIR"; WORK="$(mktemp -d "$TARGET_DIR/linux-package.XXXXXX")"
# Un guion no vale en la versión de un paquete: 1.0.0-rc.1 pasa a 1.0.0~rc.1, que va antes que 1.0.0.
PKG_VERSION="${VERSION//-/\~}"
SUMMARY="Biblioteca, retoque y layouts para las fotos de tu Fujifilm"
HOMEPAGE="https://github.com/fujifilm-express/fujifilm-express-app"

echo "Fujifilm Express $VERSION (Linux $ARCH)"
[ "$BUILD" = 0 ] || cargo build --release --locked -p fujifilm-express
BIN="$TARGET_DIR/release/$ID"
[ -x "$BIN" ] || fail "no encuentro $BIN"

# Los mismos ficheros en los tres paquetes.
TREE="$WORK/tree"
install -Dm755 "$BIN" "$TREE/bin/$ID"
install -Dm644 packaging/linux/$ID.desktop "$TREE/share/applications/$ID.desktop"
install -Dm644 assets/app-icon/icon.svg "$TREE/share/icons/hicolor/scalable/apps/$ID.svg"
install -Dm644 packaging/linux/70-$ID.rules "$TREE/lib/udev/rules.d/70-$ID.rules"
install -Dm644 README.md "$TREE/share/doc/$ID/README.md"

# La glibc más nueva que pide. MAX_GLIBC, que pone la release, corta si dejaría fuera a sistemas que se prometen.
GLIBC="$(objdump -T "$BIN" | grep -o 'GLIBC_[0-9][0-9.]*' | sed 's/^GLIBC_//' | sort -uV | tail -n 1)"
[ -n "$GLIBC" ] || fail "no sé qué glibc necesita"
echo "Necesita glibc $GLIBC o posterior"
[ -z "${MAX_GLIBC:-}" ] || [ "$(printf '%s\n%s\n' "$GLIBC" "$MAX_GLIBC" | sort -V | tail -n 1)" = "$MAX_GLIBC" ] ||
  fail "necesita glibc $GLIBC, posterior a $MAX_GLIBC: hay que compilar en un sistema más antiguo"

cp -r "$TREE" "$WORK/$NAME"
tar -C "$WORK" --owner=0 --group=0 -czf "$DIST/$NAME.tar.gz" "$NAME"

DEB="$WORK/deb"; mkdir -p "$DEB/DEBIAN"; cp -r "$TREE" "$DEB/usr"
# WebKitGTK 2.42 es la primera que entiende todo lo que usa la interfaz.
cat > "$DEB/DEBIAN/control" <<CONTROL
Package: $ID
Version: $PKG_VERSION
Architecture: $DEB_ARCH
Maintainer: Fujifilm Express <fujifilm-express@users.noreply.github.com>
Installed-Size: $(du -sk "$DEB/usr" | cut -f1)
Depends: libc6 (>= $GLIBC), libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0 (>= 2.42)
Recommends: curl, libglib2.0-bin, xdg-utils
Section: graphics
Priority: optional
Homepage: $HOMEPAGE
Description: $SUMMARY
 Importa de la tarjeta, ordena, retoca, monta layouts y exporta para redes o imprenta.
CONTROL
dpkg-deb --root-owner-group --build "$DEB" "$DIST/$NAME.deb" >/dev/null

if command -v rpmbuild >/dev/null; then
  RPM="$WORK/rpm"; mkdir -p "$RPM"
  cat > "$RPM/$ID.spec" <<SPEC
Name: $ID
Version: $PKG_VERSION
Release: 1
Summary: $SUMMARY
License: LicenseRef-Proprietary
URL: $HOMEPAGE
Requires: gtk3, webkit2gtk4.1 >= 2.42
Recommends: curl, xdg-utils
AutoReqProv: no

%description
Importa de la tarjeta, ordena, retoca, monta layouts y exporta para redes o imprenta.

%install
mkdir -p %{buildroot}
cp -r $TREE %{buildroot}/usr

%files
/usr/bin/$ID
/usr/share/applications/$ID.desktop
/usr/share/icons/hicolor/scalable/apps/$ID.svg
/usr/share/doc/$ID
/usr/lib/udev/rules.d/70-$ID.rules
SPEC
  rpmbuild --define "_topdir $RPM" --target "$(uname -m)" -bb "$RPM/$ID.spec" >/dev/null
  cp "$RPM/RPMS/$(uname -m)/"*.rpm "$DIST/$NAME.rpm"
else
  echo "Sin rpmbuild no hay .rpm"
fi

# La abre de verdad desde lo empaquetado: la interfaz tiene que llegar a hablar con el motor.
if [ "$SMOKE" = 1 ]; then
  T="$WORK/prueba"; mkdir "$T"; tar -C "$T" -xzf "$DIST/$NAME.tar.gz"
  run=("$T/$NAME/bin/$ID"); [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || run=(xvfb-run -a "${run[@]}")
  FUJI_DATA="$T/datos" FUJI_READY="$T/lista" setsid "${run[@]}" & P=$!
  # El grupo entero: xvfb-run no se lleva consigo la app, y abierta impediría probar otra.
  trap 'kill -- -$P 2>/dev/null || true' EXIT
  for _ in $(seq 60); do [ -e "$T/lista" ] && break; kill -0 $P 2>/dev/null || fail "la app se ha cerrado sola"; sleep 0.5; done
  [ -e "$T/lista" ] || fail "la ventana no ha cargado la interfaz"
  [ -e "$T/datos/library.db" ] || fail "no se ha creado la biblioteca"
  echo "Correcto: se abre"
fi
ls -l "$DIST"
