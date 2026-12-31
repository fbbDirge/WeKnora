@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title DeepSeek Harness - Enterprise Market
set "DSH_MARKET_SCRIPT=%~dp0dsh-market-installer\install.cjs"
if not exist "%DSH_MARKET_SCRIPT%" (
  echo 请先右键选择「全部解压」，再双击解压文件夹内的安装脚本。
  pause
  exit /b 1
)
set "NODE_OPTIONS="
set "NODE_PATH="
echo 正在准备安装企业登录和企业插件市场…
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" ^
  "$roots=@($env:DSH_APP_DIR); $keys=@('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*');" ^
  "$roots+=@(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'DeepSeek Harness*' } | ForEach-Object { $_.InstallLocation });" ^
  "foreach($base in @(($env:LOCALAPPDATA+'\Programs'), $env:LOCALAPPDATA, $env:ProgramFiles, $env:ProgramW6432, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))){ if($base){ foreach($dir in @('DeepSeek Harness','deepseek-harness','dsh-desktop')){ $roots+=Join-Path $base $dir } } };" ^
  "$launcher=Get-Command dsh.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if($launcher){$roots+=[IO.Path]::GetFullPath((Join-Path (Split-Path $launcher.Source) '..\..\..\..'))};" ^
  "$exe=$null; foreach($dir in $roots){ if(-not $dir){continue}; $bin=Join-Path $dir 'DeepSeek Harness.exe'; if((Test-Path -LiteralPath $bin -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $dir 'resources\runtime\cli\bin\dsh.cmd') -PathType Leaf)){ $exe=$bin; break } };" ^
  "if(-not $exe){ Write-Host '未找到官方 DeepSeek Harness。请先安装并打开一次客户端，再退出重试。自定义目录可通过 DSH_APP_DIR 指定。'; exit 1 };" ^
  "function Running { Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } };" ^
  "if(Running){ Write-Host '请保存工作并从系统托盘完全退出 DeepSeek Harness，退出后将自动继续。'; for($i=0; $i -lt 120 -and (Running); $i++){ Start-Sleep 1 }; if(Running){ Write-Host '客户端仍在运行，请完全退出后重试。'; exit 1 } };" ^
  "$env:ELECTRON_RUN_AS_NODE='1'; & $exe $env:DSH_MARKET_SCRIPT | Out-Host; exit $LASTEXITCODE"
set "result=%ERRORLEVEL%"
if not "%result%"=="0" echo 安装未完成，请查看上面的提示。
pause
exit /b %result%
