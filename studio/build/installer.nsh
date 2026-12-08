; the native engine is built with the dynamic Visual C++ runtime
!macro customInstall
  IfFileExists "$INSTDIR\resources\engine\vc_redist.x64.exe" 0 +2
    ExecWait '"$INSTDIR\resources\engine\vc_redist.x64.exe" /install /quiet /norestart'
!macroend
