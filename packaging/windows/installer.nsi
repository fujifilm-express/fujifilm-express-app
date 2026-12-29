; Instalador por usuario: no pide permisos de administrador. Lo compila package.ps1.
; /ABRIR es para las actualizaciones: espera a que la app se cierre y la abre al terminar.
; Instala encima de una versión anterior y se puede ejecutar sin ventanas con /S.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!define NAME "Fuji Companion"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FujiCompanion"
Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Fuji Companion"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Fuji Companion.exe"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Spanish"

Var Reopen
Function .onInit
  StrCpy $Reopen 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ABRIR" $R1
  IfErrors +2 0
  StrCpy $Reopen 1
FunctionEnd

; Tras actualizar, y también si no se ha podido, la app vuelve a abrirse.
Function Reopen
  StrCmp $Reopen 1 0 +2
  Exec '"$INSTDIR\Fuji Companion.exe"'
FunctionEnd

; La app acaba de lanzar este instalador y se está cerrando: hasta 30 segundos de margen.
Function WaitForExit
  StrCmp $Reopen 1 0 done
  StrCpy $1 0
  again:
  ClearErrors
  FileOpen $0 "$INSTDIR\Fuji Companion.exe" a
  IfErrors 0 closed
  IntOp $1 $1 + 1
  IntCmp $1 60 failed 0 failed
  Sleep 500
  Goto again
  closed:
  FileClose $0
  Goto done
  failed:
  Abort
  done:
FunctionEnd

; Un ejecutable en uso no se puede sustituir ni borrar.
!macro CLOSED
  retry:
  ClearErrors
  IfFileExists "$INSTDIR\Fuji Companion.exe" 0 free
  FileOpen $0 "$INSTDIR\Fuji Companion.exe" a
  IfErrors 0 close
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Cierra ${NAME} para continuar." /SD IDCANCEL IDRETRY retry
  Abort
  close:
  FileClose $0
  free:
!macroend

Section
  Call WaitForExit
  !insertmacro CLOSED
  SetOutPath "$INSTDIR"
  File "/oname=Fuji Companion.exe" "${EXE}"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\Fuji Companion.exe"
  ; Al actualizar no se repone el del escritorio, por si el usuario lo quitó.
  StrCmp $Reopen 1 +2 0
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\Fuji Companion.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Fujifilm Express"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Fuji Companion.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  Call Reopen
SectionEnd

; La biblioteca (estrellas, álbumes, recetas) está en %LOCALAPPDATA%\Fuji Companion y no se borra al desinstalar.
Section "Uninstall"
  !insertmacro CLOSED
  Delete "$INSTDIR\Fuji Companion.exe"
  Delete "$INSTDIR\Desinstalar.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
