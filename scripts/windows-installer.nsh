!include LogicLib.nsh
!include Win\COM.nsh

; In builder 26.18 the directory page is already defined at customHeader.
; Keep it, but let installUtil preserve links for same-directory reinstalls,
; including manual installs without --updated. Builder still checks the old
; KeepShortcuts capability and that the EXE exists in the chosen directory.
!macro customHeader
  !ifdef allowToChangeInstallationDirectory
    !undef allowToChangeInstallationDirectory
  !endif
!macroend

; Change only the icon of links that still exist. Preserve deleted shortcuts,
; customized arguments, working directories and AppUserModelIDs on upgrades.
!macro ABF_CheckShortcut LINK ACTION
  ${If} ${FileExists} "${LINK}"
    Push $4
    StrCpy $4 0
    Push $0
    Push $1
    Push $2
    Push $3
    StrCpy $0 0
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      StrCpy $1 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}", .r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${LINK}", 0).r2'
        ${If} $2 = 0
          ${IShellLink::GetPath} $0 '(.r3, ${NSIS_MAX_STRLEN}, 0, 0).r2'
        ${EndIf}
        ${If} $2 = 0
        ${AndIf} $3 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          StrCpy $4 1
          !if "${ACTION}" == "refresh"
            ${IShellLink::SetIconLocation} $0 '("$INSTDIR\resources\${ABF_SHORTCUT_ICON}", 0).r2'
            ${If} $2 = 0
              ${IPersistFile::Save} $1 '("${LINK}", 1).r2'
              ${If} $2 = 0
                ; SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH.
                System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "${LINK}", p 0)'
              ${EndIf}
            ${EndIf}
          !endif
        ${EndIf}
        ${If} $2 != 0
          DetailPrint "Could not process shortcut: ${LINK} (HRESULT $2)"
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    !if "${ACTION}" == "uninstall"
      ; Builder deletes by filename after this hook. Redirect its two cleanup
      ; operations to an unused temporary path if ownership is not confirmed.
      ${If} $4 != 1
        StrCpy ${LINK} "$PLUGINSDIR\abf-unowned.lnk"
      ${EndIf}
    !endif
    Pop $4
  ${EndIf}
!macroend

!macro ABF_RefreshShortcutIcon LINK
  ${If} ${FileExists} "$INSTDIR\resources\${ABF_SHORTCUT_ICON}"
    !insertmacro ABF_CheckShortcut "${LINK}" "refresh"
  ${EndIf}
!macroend

!macro customUnInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    !insertmacro ABF_CheckShortcut "$oldDesktopLink" "uninstall"
  !endif
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    !insertmacro ABF_CheckShortcut "$oldStartMenuLink" "uninstall"
  !endif
!macroend

!macro customInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${IfNot} ${isNoDesktopShortcut}
      !insertmacro ABF_RefreshShortcutIcon "$newDesktopLink"
    ${EndIf}
  !endif
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    !insertmacro ABF_RefreshShortcutIcon "$newStartMenuLink"
  !endif
!macroend
