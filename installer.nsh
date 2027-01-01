; Portable mode: if `portable.txt` is in the same folder as the installer, install into that folder
!macro customInit
  ${If} ${FileExists} "$EXEDIR\portable.txt"
    StrCpy $INSTDIR $EXEDIR
  ${EndIf}
!macroend
