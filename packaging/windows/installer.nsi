; Instalador por usuario: no pide permisos de administrador. Lo compila package.ps1.
; /ABRIR es para las actualizaciones: espera a que la app se cierre y la abre al terminar.
; Instala encima de una versión anterior y se puede ejecutar sin ventanas con /S.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!define NAME "Fujifilm Express"
!define EXENAME "Fujifilm Express.exe"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FujifilmExpress"
; Hasta la 0.6 la app se llamaba así: se sustituye y no queda nada suyo.
!define OLDNAME "Fuji Companion"
!define OLDKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FujiCompanion"
Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXENAME}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
; El primero es el que se usa si Windows no está en ninguno de los dos.
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Spanish"
LangString CLOSE ${LANG_ENGLISH} "Close ${NAME} to continue."
LangString CLOSE ${LANG_SPANISH} "Cierra ${NAME} para continuar."

Var Reopen
Var Old ; carpeta de la versión con el nombre antiguo, si la hay
Function .onInit
  ReadRegStr $Old HKCU "${OLDKEY}" "InstallLocation"
  StrCmp $Old "" 0 +3
  IfFileExists "$LOCALAPPDATA\Programs\${OLDNAME}\${OLDNAME}.exe" 0 +2
  StrCpy $Old "$LOCALAPPDATA\Programs\${OLDNAME}"
  ; Una actualización trae la carpeta antigua. Si era la de siempre, se pasa a la nueva.
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\${OLDNAME}" 0 +2
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${NAME}"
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
  Exec '"$INSTDIR\${EXENAME}"'
FunctionEnd

; La app acaba de lanzar este instalador y se está cerrando: hasta 30 segundos de margen.
!macro WAIT FILE
  !define ID ${__LINE__}
  StrCpy $1 0
  again_${ID}:
  IfFileExists "${FILE}" 0 closed_${ID}
  ClearErrors
  FileOpen $0 "${FILE}" a
  IfErrors 0 opened_${ID}
  IntOp $1 $1 + 1
  IntCmp $1 60 failed_${ID} 0 failed_${ID}
  Sleep 500
  Goto again_${ID}
  failed_${ID}:
  Abort
  opened_${ID}:
  FileClose $0
  closed_${ID}:
  !undef ID
!macroend
Function WaitForExit
  StrCmp $Reopen 1 0 done
  !insertmacro WAIT "$INSTDIR\${EXENAME}"
  StrCmp $Old "" done
  !insertmacro WAIT "$Old\${OLDNAME}.exe"
  done:
FunctionEnd

; Un ejecutable en uso no se puede sustituir ni borrar.
!macro CLOSED FILE
  !define ID ${__LINE__}
  retry_${ID}:
  ClearErrors
  IfFileExists "${FILE}" 0 free_${ID}
  FileOpen $0 "${FILE}" a
  IfErrors 0 close_${ID}
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CLOSE)" /SD IDCANCEL IDRETRY retry_${ID}
  Abort
  close_${ID}:
  FileClose $0
  free_${ID}:
  !undef ID
!macroend

; Quita la versión con el nombre antiguo, ya sustituida. La biblioteca la traslada la app al abrirse.
Function RemoveOld
  StrCmp $Old "" done
  Delete "$Old\${OLDNAME}.exe"
  StrCmp $Old $INSTDIR same
  Delete "$Old\Desinstalar.exe"
  RMDir "$Old"
  same:
  Delete "$SMPROGRAMS\${OLDNAME}.lnk"
  ; Quien tenía el acceso del escritorio lo conserva, con el nombre nuevo.
  IfFileExists "$DESKTOP\${OLDNAME}.lnk" 0 key
  Delete "$DESKTOP\${OLDNAME}.lnk"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${EXENAME}"
  key:
  DeleteRegKey HKCU "${OLDKEY}"
  done:
FunctionEnd

Section
  Call WaitForExit
  !insertmacro CLOSED "$INSTDIR\${EXENAME}"
  StrCmp $Old "" fresh
  !insertmacro CLOSED "$Old\${OLDNAME}.exe"
  fresh:
  SetOutPath "$INSTDIR"
  File "/oname=${EXENAME}" "${EXE}"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${EXENAME}"
  ; Al actualizar no se repone el del escritorio, por si el usuario lo quitó.
  StrCmp $Reopen 1 +2 0
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Fujifilm Express"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  Call RemoveOld
  ; Que Windows vuelva a leer el icono: guarda el de la versión anterior.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  Call Reopen
SectionEnd

; La biblioteca (estrellas, álbumes, recetas) está en %LOCALAPPDATA%\Fujifilm Express y no se borra al desinstalar.
Section "Uninstall"
  !insertmacro CLOSED "$INSTDIR\${EXENAME}"
  Delete "$INSTDIR\${EXENAME}"
  Delete "$INSTDIR\Desinstalar.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
