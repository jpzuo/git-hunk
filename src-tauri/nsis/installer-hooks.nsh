; One-time clean-up for the git-hunk -> Hunklight installer rename.
;
; Changing `productName` also changes the NSIS uninstall registry key and the
; default install directory. Without this hook an in-place upgrade (and the
; updater's silent /UPDATE run) would leave the old git-hunk copy installed
; next to the new Hunklight version.
;
; The hook runs before the new files are copied and only looks at the fixed
; legacy uninstall key, so it never touches the new Hunklight installation.
; The legacy uninstaller is run silently WITHOUT /DELETEAPPDATA: application
; data is keyed by the unchanged bundle identifier and must be preserved.
!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1

  ; Legacy installs default to the current user (HKCU); also look in HKLM for
  ; machines where git-hunk was installed for all users.
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\git-hunk" "UninstallString"
  StrCmp $R0 "" HunklightCheckMachineLegacy
  Goto HunklightLegacyUninstallFound

  HunklightCheckMachineLegacy:
  ReadRegStr $R0 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\git-hunk" "UninstallString"
  StrCmp $R0 "" HunklightLegacyUninstallDone

  HunklightLegacyUninstallFound:
  ; UninstallString is quoted: "C:\...\uninstall.exe". Strip the quotes.
  StrCpy $R0 $R0 -1 1
  ${GetParent} $R0 $R1
  IfFileExists "$R0" 0 HunklightLegacyUninstallDone

  DetailPrint "Removing previous git-hunk installation..."
  ; `_?=` keeps the uninstaller in its own directory so ExecWait waits for the
  ; removal to finish. No /DELETEAPPDATA: keep the user's settings and repos.
  ExecWait '"$R0" /S _?=$R1'

  ; With `_?=` the uninstaller cannot delete itself; remove it and the now
  ; empty legacy directory.
  Delete "$R0"
  RMDir "$R1"

  ; The legacy uninstaller keeps the install-location record when app data is
  ; preserved. The uninstall key is normally removed by it already; delete
  ; both explicitly so a broken legacy uninstaller cannot leave ghost entries.
  ; These names are fixed to the old brand and cannot match Hunklight's keys.
  DeleteRegKey HKCU "Software\tauri-app\git-hunk"
  DeleteRegKey HKLM "Software\tauri-app\git-hunk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\git-hunk"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\git-hunk"

  HunklightLegacyUninstallDone:
  ; Restore the new version's output directory (the legacy uninstaller may
  ; have removed a manually selected directory with the same path).
  SetOutPath $INSTDIR

  Pop $R1
  Pop $R0
!macroend
