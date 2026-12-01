!macro NSIS_HOOK_POSTINSTALL
  ; 1. Clean up legacy ShibaPDF <=2.5.0 fileAssociations hijack ("PDF Document" ProgID)
  ReadRegStr $0 SHCTX "Software\Classes\.pdf" ""
  ${If} $0 == "PDF Document"
    ReadRegStr $1 SHCTX "Software\Classes\.pdf" "PDF Document_backup"
    ${If} $1 != ""
    ${AndIf} $1 != "PDF Document"
      WriteRegStr SHCTX "Software\Classes\.pdf" "" "$1"
    ${Else}
      DeleteRegValue SHCTX "Software\Classes\.pdf" ""
    ${EndIf}
  ${EndIf}
  DeleteRegValue SHCTX "Software\Classes\.pdf" "PDF Document_backup"

  ReadRegStr $2 SHCTX "Software\Classes\PDF Document\shell\open\command" ""
  ${If} $2 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    DeleteRegKey SHCTX "Software\Classes\PDF Document"
  ${EndIf}
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.pdf\OpenWithProgids" "PDF Document"

  ; 2. Register non-hijacking ShibaPDF.PDF ProgID & optional "Open With" entries
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF" "" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF" "FriendlyTypeName" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF\shell" "" "open"
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF\shell\open" "" "Open with ${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr SHCTX "Software\Classes\ShibaPDF.PDF\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}" "" "{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}"

  ; Applications entry for Explorer "Open With"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".pdf" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""

  ; Optional OpenWithProgids (does NOT override user's default PDF reader)
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "ShibaPDF.PDF" ""

  ; Windows RegisteredApplications (Settings -> Default Apps)
  WriteRegStr SHCTX "Software\ShibaPDF\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\ShibaPDF\Capabilities" "ApplicationDescription" "ShibaPDF — PDF Reader & Prepress Studio"
  WriteRegStr SHCTX "Software\ShibaPDF\Capabilities\FileAssociations" ".pdf" "ShibaPDF.PDF"
  WriteRegStr SHCTX "Software\RegisteredApplications" "ShibaPDF" "Software\ShibaPDF\Capabilities"

  ; 3. Register native COM IThumbnailProvider DLL
  WriteRegStr SHCTX "Software\Classes\CLSID\{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}" "" "ShibaPDF PDF Thumbnail Provider"
  WriteRegStr SHCTX "Software\Classes\CLSID\{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}\InprocServer32" "" "$INSTDIR\shibapdf_thumb.dll"
  WriteRegStr SHCTX "Software\Classes\CLSID\{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}\InprocServer32" "ThreadingModel" "Both"

  ; Register fallback .pdf thumbnail handler only if neither HKCU nor HKLM already provides one
  ReadRegStr $3 HKCU "Software\Classes\.pdf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}" ""
  ReadRegStr $4 HKLM "Software\Classes\.pdf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}" ""
  ${If} $3 == ""
  ${AndIf} $4 == ""
    WriteRegStr SHCTX "Software\Classes\.pdf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}" "" "{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}"
  ${EndIf}

  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\RegisteredApplications" "ShibaPDF"
  DeleteRegKey SHCTX "Software\ShibaPDF"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "ShibaPDF.PDF"
  DeleteRegKey SHCTX "Software\Classes\ShibaPDF.PDF"
  DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"

  ReadRegStr $0 SHCTX "Software\Classes\.pdf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}" ""
  ${If} $0 == "{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}"
    DeleteRegKey SHCTX "Software\Classes\.pdf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96}"
  ${EndIf}

  DeleteRegKey SHCTX "Software\Classes\CLSID\{B7D4E8F1-5A3C-4C2B-9E1D-8A4F2C6E7B91}"
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
