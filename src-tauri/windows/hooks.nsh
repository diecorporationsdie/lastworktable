; Хуки установщика LAST WORK TABLE.
;
; Зачем: контекстное меню «Открыть в LAST WORK TABLE» должно появляться сразу после
; установки, как в VS Code, а не после того, как пользователь найдёт пункт в
; меню самой IDE. Установщик знает точный путь к `LAST WORK TABLE.exe`, поэтому
; прописывает его в реестр сам.
;
; Почему HKCU, а не HKLM: пункт меню не требует прав администратора и
; действует только для текущего пользователя. Писать в HKLM значило бы
; просить UAC на каждое изменение.
;
; Что прописывается:
;   Directory\shell       — правый клик на папке
;   Directory\Background  — правый клик на пустом месте внутри папки
;   *\shell               — правый клик на файле
;
; `%V` — путь к папке (для Directory\Background), `%1` — к объекту.

!macro NSIS_HOOK_POSTINSTALL
  ; --- Папка ---
  WriteRegStr HKCU "Software\Classes\Directory\shell\LAST_WORK_TABLE" "" "Открыть в LAST WORK TABLE"
  WriteRegStr HKCU "Software\Classes\Directory\shell\LAST_WORK_TABLE" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\LAST_WORK_TABLE\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'

  ; --- Фон папки (клик по пустому месту) ---
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LAST_WORK_TABLE" "" "Открыть в LAST WORK TABLE"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LAST_WORK_TABLE" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LAST_WORK_TABLE\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%V"'

  ; --- Файл ---
  WriteRegStr HKCU "Software\Classes\*\shell\LAST_WORK_TABLE" "" "Открыть в LAST WORK TABLE"
  WriteRegStr HKCU "Software\Classes\*\shell\LAST_WORK_TABLE" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\LAST_WORK_TABLE\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Удаление не должно оставлять битые пункты меню со ссылкой на удалённый exe.
  DeleteRegKey HKCU "Software\Classes\Directory\shell\LAST_WORK_TABLE"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\LAST_WORK_TABLE"
  DeleteRegKey HKCU "Software\Classes\*\shell\LAST_WORK_TABLE"
!macroend
