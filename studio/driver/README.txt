Virtual audio driver (EapoVad)
==============================
Build it with the "Build driver (experimental)" workflow and copy eapovad.sys, eapovad.inf and eapovad.cat
into this folder before packaging. The driver is not signed for production yet:

  1. bcdedit /set testsigning on   (administrator, reboot)
  2. pnputil /add-driver eapovad.inf /install
  3. devcon install eapovad.inf Root\EapoVad

"Equalizer APO Output 1..8" then appear in the Windows sound settings and Equalizer APO Studio uses them.
