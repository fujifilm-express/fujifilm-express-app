; Instalador por usuario: no pide permisos de administrador. Lo compila package.ps1.
; Instala encima de una versión anterior y se puede ejecutar sin ventanas con /S.
Unicode true
!include "MUI2.nsh"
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
  !insertmacro CLOSED
  SetOutPath "$INSTDIR"
  File "/oname=Fuji Companion.exe" "${EXE}"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\Fuji Companion.exe"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\Fuji Companion.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Fujifilm Express"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Fuji Companion.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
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
