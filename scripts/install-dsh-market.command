#!/bin/bash
# Run with the official Desktop runtime. Do not install system-wide dependencies.
set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
folder=$(cd "$(dirname "$0")" && pwd -P)
helper="$folder/dsh-market-installer/install.cjs"
fail() {
  printf '\n%s\n' "$*" >&2
  if [[ -t 0 ]]; then read -r -p '按回车键关闭窗口。' _ || true; fi
  exit 1
}
[[ -f "$helper" ]] || fail '请先完整解压 ZIP，再双击文件夹内的安装脚本。'
app=""
for candidate in "${DSH_APP_DIR:-}" "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app"; do
  if [[ -n "$candidate" && -x "$candidate/Contents/MacOS/DeepSeek Harness" && -x "$candidate/Contents/Resources/runtime/cli/bin/dsh" ]]; then
    app="$candidate"
    break
  fi
done
[[ -n "$app" ]] || fail '未找到官方客户端。请把 DeepSeek Harness 拖到「应用程序」，启动一次后退出再安装。'
binary="$app/Contents/MacOS/DeepSeek Harness"
echo '正在准备安装企业登录和企业插件市场…'
running() { ps -ax -o comm= | grep -Fqx -- "$binary"; }
if running; then
  echo '请先保存工作，按 Command + Q 完全退出 DeepSeek Harness。退出后安装将自动继续。'
  for ((i=0; i<120; i++)); do
    running || break
    sleep 1
  done
  if running; then fail '客户端仍在运行。完全退出后请重新双击安装脚本。'; fi
fi
unset NODE_OPTIONS NODE_PATH
ELECTRON_RUN_AS_NODE=1 "$binary" "$helper" || fail '安装未完成，请查看上面的提示。'
