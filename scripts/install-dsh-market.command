#!/bin/bash
# Run from the extracted installer folder, or directly from the source checkout.
set -euo pipefail
umask 077
fail() {
  echo "$*" >&2
  exit 1
}

version=0.4.5
digest=8344a3b7e6f38e3c0b56139721a73e096bd42a4ab6a9c8570ffc75d0ede0a2c8
name=dsh-enterprise-market
filename="$name-$version.tgz"
folder=$(cd "$(dirname "$0")" && pwd -P)
source_file="$folder/$filename"
if [[ ! -f "$source_file" ]]; then
  source_file="$folder/../packages/$filename"
fi
[[ -f "$source_file" ]] || fail "缺少 $filename，请完整解压安装包后再运行。"
home_dir=${DSH_HOME:-"$HOME/.dsh"}
case "$home_dir" in
  "~/"*) home_dir="$HOME/${home_dir:2}" ;;
  /*) ;;
  *) home_dir="$PWD/$home_dir" ;;
esac
[[ -d "$home_dir" ]] || fail "请先启动一次 DeepSeek Harness，完全退出后再运行。"
home_dir=$(cd "$home_dir" && pwd -P)
export DSH_HOME="$home_dir"
profile="$home_dir/profiles/desktop"
for app in "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app"; do
  cli="$app/Contents/Resources/runtime/cli/bin/dsh"
  if [[ -x "$cli" ]]; then break; fi
done
[[ -x "$cli" ]] || fail "请先将官方 DeepSeek Harness 安装到「应用程序」。"
[[ -f "$profile/package.json" ]] || fail "请先打开一次 DeepSeek Harness，按 Command + Q 完全退出后重新运行。"

store="$home_dir/enterprise-plugins"
mkdir -p "$store"
temporary=$(mktemp "$store/.market.XXXXXXXX")
trap 'rm -f "$temporary"' EXIT
cp "$source_file" "$temporary"
actual=$(shasum -a 256 "$temporary" | awk '{print $1}')
[[ "$actual" == "$digest" ]] || fail "安装包校验未通过，请重新下载。"
mv -f "$temporary" "$store/$filename"
echo "正在安装企业插件商店 ${version}。如果客户端正在运行，请先按 Command + Q 退出。"
if ! "$cli" plugin --profile desktop add "$store/$filename"; then
  fail "安装失败，请确认已退出客户端并检查网络，然后重试。"
fi
manifest="$profile/node_modules/$name/package.json"
installed=$(/usr/bin/plutil -extract version raw -o - "$manifest" 2>/dev/null || true)
[[ "$installed" == "$version" ]] || fail "未能在桌面配置中确认商店版本，请查看上方安装日志。"
bundles=$(/usr/bin/plutil -extract dsh.profile.bundles json -o - "$profile/package.json")
[[ "$bundles" == *\"dsh-enterprise-market\"* ]] || fail "商店已安装，请在客户端「插件」中启用企业插件市场并重启。"
echo "企业插件商店 $version 安装成功。重新打开 DeepSeek Harness，在左侧选择「企业插件市场」。"
