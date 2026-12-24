!include LogicLib.nsh
!include Win\COM.nsh

; Change only the icon of links that still exist. Preserve deleted shortcuts,
; customized arguments, working directories and AppUserModelIDs on upgrades.
!macro ABF_RefreshShortcutIcon LINK
  ${If} ${FileExists} "${LINK}"
  ${AndIf} ${FileExists} "$INSTDIR\resources\${ABF_SHORTCUT_ICON}"
    Push $0
    Push $1
    Push $2
    StrCpy $0 0
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      StrCpy $1 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}", .r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${LINK}", 0).r2'
        ${If} $2 = 0
          ${IShellLink::SetIconLocation} $0 '("$INSTDIR\resources\${ABF_SHORTCUT_ICON}", 0).r2'
          ${If} $2 = 0
            ${IPersistFile::Save} $1 '("${LINK}", 1).r2'
            ${If} $2 = 0
              ; SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH.
              System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x1005, w "${LINK}", p 0)'
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${If} $2 != 0
          DetailPrint "Could not refresh shortcut icon: ${LINK} (HRESULT $2)"
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro ABF_RefreshShortcutIcon "$newDesktopLink"
  !insertmacro ABF_RefreshShortcutIcon "$newStartMenuLink"
!macroend
