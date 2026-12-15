; "Failed to kill Orbit": Tauri's own check (Restart Manager on the main binary) aborts when one copy will not shut down.
; Orbit runs helpers under the same name (the taskbar guardian, the Win-key hook), and they exit right as Orbit quits,
; so the check raced their exit. Close Orbit gracefully first (it restores the taskbar on WM_CLOSE, invariant 2), then
; wait up to 10 s for every copy of the main binary to be gone before that check runs.
!macro WAIT_FOR_ORBIT_EXIT
  StrCpy $R7 0
  ${Do}
    ; find exits 0 while the main binary is listed.
    nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq ${MAINBINARYNAME}.exe" /NH | find /I "${MAINBINARYNAME}.exe"'
    Pop $R6
    ${If} $R6 != 0
      ${Break}
    ${EndIf}
    ${If} $R7 = 0
      nsExec::Exec 'taskkill /IM "${MAINBINARYNAME}.exe"'
      Pop $R6
    ${EndIf}
    Sleep 500
    IntOp $R7 $R7 + 1
  ${LoopUntil} $R7 >= 20
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro WAIT_FOR_ORBIT_EXIT
!macroend

; A configured shell must still exist at the next sign-in.
!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $R9 HKCU "Software\Microsoft\Windows\CurrentVersion\Policies\System" "Shell"
  ${If} $R9 == "$INSTDIR\${MAINBINARYNAME}.exe"
  ${OrIf} $R9 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
    IfSilent orbit_shell_abort
    MessageBox MB_OK|MB_ICONSTOP "Restore the default Custom User Interface policy for this account before uninstalling Orbit."
    orbit_shell_abort:
    Abort
  ${EndIf}
  ; Updates preserve the selected launch mode. Remove our scheduled task on uninstall.
  ${If} $UpdateMode != 1
    ReadRegStr $R9 HKCU "Software\SV DATCORE\Orbit\SignInTrial" "DatcoreOrbit"
    ReadRegStr $R7 HKCU "Software\SV DATCORE\Orbit\PriorityStartup" "DatcoreOrbit"
    ${If} $R9 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --orbit-sign-in'
    ${OrIf} $R7 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --orbit-sign-in'
      StrCpy $R8 1
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --orbit-restore-classic-start' $R8
      ${If} $R8 != 0
        IfSilent orbit_trial_abort
        MessageBox MB_OK|MB_ICONSTOP "Restore standard startup in Orbit Settings before uninstalling."
        orbit_trial_abort:
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $R9 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DatcoreOrbit"
  ${If} $R9 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
  ${OrIf} $R9 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --orbit-sign-in'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DatcoreOrbit"
  ${EndIf}
  ClearErrors
!macroend
