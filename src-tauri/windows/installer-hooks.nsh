; Extra steps for the Windows installer, inserted by Tauri's NSIS template.
;
; Tauri only closes minder-tray.exe. The server it started (node\node.exe) is a
; separate process: it shuts down by itself when the tray goes away, but that
; takes seconds and can hang, and until it exits it holds node.exe and
; better_sqlite3.node open. The install then fails with "Error opening file for
; writing". So close the tray first (otherwise it restarts the server), give the
; server time to stop cleanly, then have Windows close whatever still runs this
; install's node.exe.
;
; Restart Manager finds the process by the file it uses, so other Node programs
; are never touched. Do not replace this with a PowerShell or taskkill call:
; Windows Defender flagged a test installer that did that as a trojan.

!macro MINDER_STOP_SERVER
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  Push $0
  Push $1
  Push $2
  Push $3
  ${If} ${FileExists} "$INSTDIR\node\node.exe"
    DetailPrint "Waiting for the Project Minder server to stop..."
    ; A running .exe cannot be opened for writing, so this doubles as the test
    ; for "still running". Up to 8 seconds; the server allows itself 5.
    StrCpy $1 0
    ${Do}
      ClearErrors
      FileOpen $0 "$INSTDIR\node\node.exe" a
      ${IfNot} ${Errors}
        FileClose $0
        ${ExitDo}
      ${EndIf}
      IntOp $1 $1 + 1
      ${If} $1 > 32
        DetailPrint "The server is still running. Closing it..."
        System::Call 'rstrtmgr::RmStartSession(*i .r2, i 0, w .r3) i .r0'
        ${If} $0 = 0
          System::Call 'rstrtmgr::RmRegisterResources(i r2, i 1, *w "$INSTDIR\node\node.exe", i 0, p 0, i 0, p 0) i .r0'
          ${If} $0 = 0
            ; 1 = RmForceShutdown. Can take 30 seconds: Windows asks first.
            System::Call 'rstrtmgr::RmShutdown(i r2, i 1, p 0) i .r0'
          ${EndIf}
          System::Call 'rstrtmgr::RmEndSession(i r2)'
        ${EndIf}
        ${ExitDo}
      ${EndIf}
      Sleep 250
    ${Loop}
    ClearErrors
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro MINDER_STOP_SERVER

  ; The installer only adds and overwrites files. Next.js saves rendered pages in
  ; .next\server\route-cache while it runs, under names that don't change between
  ; versions, and serves those before the installed ones. Left in place, an
  ; upgrade keeps showing the old version's pages. The folder holds only the app
  ; build; user data is in ~\.minder.
  DetailPrint "Removing the previous version's build..."
  RMDir /r "$INSTDIR\minder-server\.next"
  ClearErrors
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro MINDER_STOP_SERVER
!macroend
