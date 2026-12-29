#!/usr/bin/env bash
# Compila la aplicación y su instalador para Windows desde WSL.
# Usa el SDK y el compilador de Visual Studio Build Tools ya instalados en Windows, y makensis (NSIS) para el instalador.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$PWD/target/windows; mkdir -p "$OUT/lib" "$OUT/bin" dist
PF="/mnt/c/Program Files (x86)"
VC=$(ls -d "$PF/Microsoft Visual Studio"/*/*/VC/Tools/MSVC/* "/mnt/c/Program Files/Microsoft Visual Studio"/*/*/VC/Tools/MSVC/* 2>/dev/null | sort -V | tail -1 || true)
KIT="$PF/Windows Kits/10"; SDK=$(ls "$KIT/Lib" | sort -V | tail -1)
[ -d "$VC" ] && [ -n "$SDK" ] || { echo "Faltan Visual Studio Build Tools con el SDK de Windows"; exit 1; }
ln -sfn "$VC/lib/x64" "$OUT/lib/msvc"; ln -sfn "$KIT/Lib/$SDK/ucrt/x64" "$OUT/lib/ucrt"; ln -sfn "$KIT/Lib/$SDK/um/x64" "$OUT/lib/um"

# SQLite, el único código en C, se compila una vez con el compilador de Microsoft.
cargo fetch -q
VER=$(sed -n '/^name = "libsqlite3-sys"/{n;s/version = "\(.*\)"/\1/p}' Cargo.lock)
if [ ! -f "$OUT/sqlite-$VER/sqlite3.lib" ]; then
  mkdir -p "$OUT/sqlite-$VER"; cp ~/.cargo/registry/src/*/libsqlite3-sys-"$VER"/sqlite3/sqlite3.{c,h} "$OUT/sqlite-$VER/"
  ( cd "$OUT/sqlite-$VER"
    "$VC/bin/Hostx64/x64/cl.exe" /nologo /c /O2 /MD /W0 /DSQLITE_THREADSAFE=1 /DSQLITE_ENABLE_COLUMN_METADATA /DSQLITE_DEFAULT_FOREIGN_KEYS=1 \
      "/I$(wslpath -w "$VC/include")" "/I$(wslpath -w "$KIT/Include/$SDK/ucrt")" "/I$(wslpath -w "$KIT/Include/$SDK/um")" "/I$(wslpath -w "$KIT/Include/$SDK/shared")" sqlite3.c
    "$VC/bin/Hostx64/x64/lib.exe" /nologo /OUT:sqlite3.lib sqlite3.obj )
fi
# Icono y versión del ejecutable: la compilación espera llvm-rc; este sustituto llama al rc.exe del SDK con rutas de Windows.
cat > "$OUT/bin/llvm-rc" <<RC
#!/usr/bin/env bash
while [ \$# -gt 1 ]; do [ "\$1" = /fo ] && out=\$2; shift; done
dir=\$(dirname "\$1"); [ -f "\$dir/resource.rc" ] || { echo "OVERVIEW: LLVM Resource Converter"; exit 0; }
sed "s#\"/home/#\"\$(wslpath -m /home)/#" "\$dir/resource.rc" > "\$dir/resource-windows.rc"
exec "$KIT/bin/$SDK/x64/rc.exe" /nologo /fo "\$(wslpath -w "\$dir")\\\\\$(basename "\$out")" "\$(wslpath -w "\$dir/resource-windows.rc")"
RC
chmod +x "$OUT/bin/llvm-rc"

export PATH="$OUT/bin:$PATH" SQLITE3_LIB_DIR="$OUT/sqlite-$VER" SQLITE3_STATIC=1
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER="$(rustc --print sysroot)/lib/rustlib/x86_64-unknown-linux-gnu/bin/rust-lld"
export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS="-Lnative=$OUT/lib/msvc -Lnative=$OUT/lib/ucrt -Lnative=$OUT/lib/um"
cargo build --release --target x86_64-pc-windows-msvc "${@:--p=fuji-companion}"

# Instalador. MAKENSIS y NSISDIR permiten usar una copia de NSIS sin instalar.
if [ $# -eq 0 ]; then
  VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
  EXE=$PWD/target/x86_64-pc-windows-msvc/release/fuji-companion.exe
  "${MAKENSIS:-makensis}" -V2 "-DVERSION=$VERSION" "-DEXE=$EXE" "-DICON=$PWD/app/icons/icon.ico" "-DOUT=$PWD/dist/Fuji Companion $VERSION.exe" scripts/installer.nsi
  ls -lh dist/*.exe
fi
