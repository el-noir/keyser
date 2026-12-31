; The installer also puts the keyser command where a terminal finds it, so one download gives both. The program the app
; carries does the work itself: it leaves alone a keyser that is already there and as new, and writes down what it
; added, so that removing the app takes away only that.
!macro customInstall
  nsExec::Exec '"$INSTDIR\resources\engine\keyser.exe" app-command install'
  Pop $0
!macroend

; Runs while the old files are still there. An update is an uninstall followed by an install, and must keep the command.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$INSTDIR\resources\engine\keyser.exe" app-command remove'
    Pop $0
  ${endIf}
!macroend
