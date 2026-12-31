Unicode True
ManifestDPIAware true
RequestExecutionLevel user
CRCCheck force
SetCompressor zlib
SetCompress off
Name "企业 DSH"
Caption "安装企业 DSH"
OutFile "${OUT}"
BrandingText "简信 · 企业 DSH"
ShowInstDetails show
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!define MUI_WELCOMEPAGE_TITLE "安装企业 DSH"
!define MUI_WELCOMEPAGE_TEXT "安装程序包含 Windows x64 版 DeepSeek Harness、企业登录和企业插件市场。$\r$\n$\r$\n请先保存工作并从系统托盘完全退出 DSH。已有较高版本会保留。"
!define MUI_FINISHPAGE_TITLE "企业 DSH 安装完成"
!define MUI_FINISHPAGE_TEXT "打开 DeepSeek Harness，登录企业账号即可使用企业插件市场。之前停用过企业登录的用户可在「插件 → 已安装」中启用。"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "打开 DeepSeek Harness"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenDSH
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
Var Client

Function OpenDSH
  Exec '"$Client"'
FunctionEnd

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "此安装包需要 64 位 Windows。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
FunctionEnd

; Use the official per-user uninstall registration, including custom locations.
Function SearchRegistry
  StrCpy $0 0
  search:
    EnumRegKey $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" done
    IntOp $0 $0 + 1
    ReadRegStr $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "InstallLocation"
    StrCmp $2 "" search
    IfFileExists "$2\DeepSeek Harness.exe" 0 search
    IfFileExists "$2\resources\runtime\cli\bin\dsh.cmd" 0 search
    StrCpy $Client "$2\DeepSeek Harness.exe"
  done:
FunctionEnd

Function FindClient
  StrCpy $Client ""
  SetRegView 64
  Call SearchRegistry
  SetRegView 32
  StrCmp $Client "" 0 found
  Call SearchRegistry
  StrCmp $Client "" 0 found
  IfFileExists "$LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" 0 +2
    StrCpy $Client "$LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe"
  StrCmp $Client "" 0 found
  IfFileExists "$LOCALAPPDATA\Programs\deepseek-harness\DeepSeek Harness.exe" 0 +2
    StrCpy $Client "$LOCALAPPDATA\Programs\deepseek-harness\DeepSeek Harness.exe"
  found:
FunctionEnd

Section "企业 DSH"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  DetailPrint "正在检查 DeepSeek Harness 是否已退出…"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if (Get-Process -Name $\'DeepSeek Harness$\' -ErrorAction SilentlyContinue) {exit 1} else {exit 0}"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "请从系统托盘完全退出 DeepSeek Harness 后重试，并确认 Windows PowerShell 可用。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}

  Call FindClient
  StrCmp $Client "" installDesktop
  ClearErrors
  GetDLLVersion "$Client" $0 $1
  IfErrors installDesktop
  ; The upstream PE file version is 0.4.0.0, including release candidates.
  IntCmpU $0 4 plugins installDesktop plugins

  installDesktop:
    DetailPrint "正在安装 DeepSeek Harness 0.4.0-rc.2…"
    File /oname=DSH-Desktop.exe "${SOURCE}"
    ClearErrors
    ExecWait '"$PLUGINSDIR\DSH-Desktop.exe" /S' $0
    IfErrors desktopFailed
    StrCmp $0 0 0 desktopFailed
    Call FindClient
    StrCmp $Client "" desktopFailed plugins

  desktopFailed:
    MessageBox MB_ICONSTOP "客户端安装未完成。请确认 DSH 已退出，当前用户可安装应用且磁盘空间足够，然后重试。" /SD IDOK
    SetErrorLevel 3
    Abort

  plugins:
    DetailPrint "正在为当前用户安装企业登录和企业插件市场…"
    File "${PLUGINS}\bootstrap.cjs"
    File "${PLUGINS}\install.cjs"
    File "${PLUGINS}\*.tgz"
    System::Call 'kernel32::SetEnvironmentVariableW(w "NODE_OPTIONS", p 0)'
    System::Call 'kernel32::SetEnvironmentVariableW(w "NODE_PATH", p 0)'
    System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1")'
    nsExec::ExecToStack '"$Client" --expose-internals "$PLUGINSDIR\bootstrap.cjs"'
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", p 0)'
    ${If} $0 != 0
      DetailPrint "$1"
      MessageBox MB_ICONSTOP "客户端已就绪，插件安装未完成。请完全退出 DSH 后重试。$\r$\n$1" /SD IDOK
      SetErrorLevel 4
      Abort
    ${EndIf}
    DetailPrint "企业登录和企业插件市场已就绪。"
SectionEnd
