# 企业 DSH 桌面安装包

从仓库根目录构建，使用 macOS、Xcode 命令行工具、Python 3.11 及以上版本和 NSIS。默认使用 electron-builder 缓存的 NSIS 3.0.4.1，其他安装位置可通过 NSISDIR 指定。

```sh
python3 scripts/dsh-market-installer/desktop/build.py all --cache "$HOME/Library/Caches/jx-dsh"
python3 scripts/dsh-market-installer/downloads/preview.py packages/DSH-Desktop-0.4.0-rc.2 --site
python3 scripts/dsh-market-installer/downloads/preview.py packages/DSH-Desktop-0.4.0-rc.2
(cd packages/DSH-Desktop-0.4.0-rc.2 && shasum -a 256 -c SHA256SUMS)
```

构建前需在 `packages/` 准备与 `../install.cjs` 校验值一致的两个插件 TGZ。页面还引用同版本的 `DSH-Market-<版本>/` 中的独立插件及 ZIP，供已安装 DSH 的用户使用。生成文件后单独发布 DMG、EXE 和 `site/index.html`，保留已有文件链接。

- Mac 通用 DMG 包含两个官方客户端，按硬件选择 Apple 芯片版或 Intel 版。安装程序校验官方应用签名和版本，优先安装到「应用程序」。没有写入权限时，新装到当前用户的「应用程序」。
- Windows x64 EXE 内置原版客户端安装程序，按当前用户安装，通过卸载注册信息定位已有客户端。
- 客户端文件的 SHA-512 来自 DSH 更新源。更新版本时同步核对客户端版本、架构、签名、安装参数及桌面配置模板。Intel 使用单独的 nightly 更新源。
- 桌面安装包将 js-yaml 和 argparse 作为市场的内置依赖，保留模块及其许可证。首次安装由客户端自带的运行时初始化当前用户的 desktop 配置，再用 DSH 插件命令一次安装两个本地 TGZ。已有配置沿用原来的登录插件启用状态。
- 企业安装程序使用本地构建。Mac 使用临时签名，未公证，Windows 外层 EXE 未签名。内含客户端的原始签名不变。
