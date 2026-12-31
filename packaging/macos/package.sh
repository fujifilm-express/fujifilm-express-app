#!/usr/bin/env bash
# Compila y empaqueta Fujifilm Express para macOS: una app para Apple silicon e Intel en una imagen de disco.
# Adaptado del de Rewind OS. Solo funciona en macOS.
#
# Deja en dist/release:
#   fujifilm-express-<versión>-macos-universal.dmg
#
# Va firmada «ad hoc», sin cuenta de desarrollador de Apple: la primera vez, macOS pide confirmarla en
# Ajustes, Privacidad y seguridad, «Abrir igualmente».
#   packaging/macos/package.sh [--skip-build] [--skip-smoke]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; cd "$ROOT"
BUILD=1 SMOKE=1
for a in "$@"; do case "$a" in --skip-build) BUILD=0 ;; --skip-smoke) SMOKE=0 ;; *) echo "No conozco $a" >&2; exit 2 ;; esac; done
fail() { echo "error: $1" >&2; exit 1; }

VERSION="$(awk '/^\[workspace.package\]/{p=1;next} /^\[/{p=0} p && /^version *=/{gsub(/.*= *"|".*/,""); print; exit}' Cargo.toml)"
[ -n "$VERSION" ] || fail "no encuentro la versión en Cargo.toml"
BIN=fujifilm-express
NAME="$BIN-$VERSION-macos-universal"
DIST="$ROOT/dist/release"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}"
# Una carpeta nueva cada vez: así no hay que vaciar la anterior.
mkdir -p "$DIST" "$TARGET_DIR"; WORK="$(mktemp -d "$TARGET_DIR/macos-package.XXXXXX")"
TARGETS=(aarch64-apple-darwin x86_64-apple-darwin)
# La interfaz necesita el WebKit de Safari 17, que llega hasta macOS 13 con sus actualizaciones.
export MACOSX_DEPLOYMENT_TARGET=13.0

echo "Fujifilm Express $VERSION (macOS universal)"
if [ "$BUILD" = 1 ]; then
  for t in "${TARGETS[@]}"; do cargo build --release --locked --target "$t" -p fujifilm-express; done
fi

STAGE="$WORK/$NAME"; APP="$STAGE/Fujifilm Express.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
lipo -create -output "$APP/Contents/MacOS/$BIN" "$TARGET_DIR/${TARGETS[0]}/release/$BIN" "$TARGET_DIR/${TARGETS[1]}/release/$BIN"
lipo "$APP/Contents/MacOS/$BIN" -verify_arch arm64 x86_64 || fail "el ejecutable no es universal"

ICONS="$WORK/icon.iconset"; mkdir -p "$ICONS"
for s in 16 32 128 256 512; do
  sips -z $s $s assets/app-icon/icon-macos.png --out "$ICONS/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) assets/app-icon/icon-macos.png --out "$ICONS/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONS" -o "$APP/Contents/Resources/icon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Fujifilm Express</string>
  <key>CFBundleDisplayName</key><string>Fujifilm Express</string>
  <key>CFBundleIdentifier</key><string>io.github.r-dvl.fuji-companion</string>
  <key>CFBundleExecutable</key><string>$BIN</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>${VERSION%%-*}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleDevelopmentRegion</key><string>es</string>
  <key>CFBundleLocalizations</key><array><string>es</string><string>en</string></array>
  <key>LSMinimumSystemVersion</key><string>$MACOSX_DEPLOYMENT_TARGET</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.photography</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>Fujifilm Express se abre a tu móvil por la wifi solo cuando tú lo activas.</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --strict --verbose=2 "$APP"

# La abre de verdad desde el paquete: la interfaz tiene que llegar a hablar con el motor.
if [ "$SMOKE" = 1 ]; then
  T="$WORK/prueba"; mkdir "$T"
  FUJI_DATA="$T/datos" FUJI_READY="$T/lista" "$APP/Contents/MacOS/$BIN" & P=$!
  trap 'kill $P 2>/dev/null || true' EXIT
  for _ in $(seq 120); do [ -e "$T/lista" ] && break; kill -0 $P 2>/dev/null || fail "la app se ha cerrado sola"; sleep 0.5; done
  [ -e "$T/lista" ] || fail "la ventana no ha cargado la interfaz"
  [ -e "$T/datos/library.db" ] || fail "no se ha creado la biblioteca"
  # Para verla desde la ejecución de GitHub; si el sistema no deja capturar, no pasa nada.
  if [ -n "${SHOT:-}" ]; then sleep 6; screencapture -x "$SHOT" || true; fi
  kill $P; wait $P 2>/dev/null || true
  echo "Correcto: se abre"
fi

ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "Fujifilm Express" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DIST/$NAME.dmg" >/dev/null
hdiutil verify "$DIST/$NAME.dmg" >/dev/null
ls -l "$DIST"
