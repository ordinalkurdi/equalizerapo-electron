; the native engine is built with the dynamic Visual C++ runtime
!macro customInstall
  IfFileExists "$INSTDIR\resources\engine\vc_redist.x64.exe" 0 +2
    ExecWait '"$INSTDIR\resources\engine\vc_redist.x64.exe" /install /quiet /norestart'
  MessageBox MB_YESNO|MB_ICONQUESTION "Installation is complete. Restart the PC now so the audio effects work correctly?" /SD IDNO IDNO +2
    Reboot
!macroend
