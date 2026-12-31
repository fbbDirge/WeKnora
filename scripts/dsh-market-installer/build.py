"""Build desktop login + market installers and a standalone market archive."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
PACKAGES = SCRIPTS.parent / "packages"
BEGIN = "<!-- enterprise-market-downloads -->"
END = "<!-- /enterprise-market-downloads -->"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def add(archive, path, data, mode=0o644):
    info = zipfile.ZipInfo(path, date_time=(2026, 12, 17, 0, 0, 0))
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | mode) << 16
    archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def installer(platform, version, tarball, payload, helper, login, login_data, login_version):
    mac = platform == "mac"
    label = "macOS" if mac else "Windows"
    folder = "DSH-Market-" + version + "-" + label + "/"
    script = "install-dsh-market." + ("command" if mac else "cmd")
    launcher = (SCRIPTS / script).read_text(encoding="utf-8")
    if not mac:
        launcher = launcher.replace("\n", "\r\n")
    quit_app = "按 Command + Q 退出客户端。" if mac else "从系统托盘退出客户端。"
    instructions = "\r\n".join([
        f"DeepSeek Harness 企业登录 {login_version} 和企业插件市场 {version} · {label}",
        "",
        "1. 首次使用先安装官方 DeepSeek Harness 并打开一次。" + quit_app,
        "2. 完整解压 ZIP，保留 dsh-market-installer 文件夹。双击 " + script + "。",
        "3. 提示安装成功后，重新打开 DeepSeek Harness，登录企业账号，点击左侧「企业插件市场」。",
        "",
        "首次安装会同时安装并启用企业登录和企业插件市场。升级时保留本机较高版本。",
        "如果之前停用了企业登录插件，可在「插件 → 已安装」中重新启用。",
        "以后管理员发布新域名后，请完全退出并重新打开客户端以同步配置。",
        "安装时请保持联网。无需安装 Node.js 或手动修改客户端文件。",
        "插件包会保存到 DSH_HOME 下的 enterprise-plugins 文件夹，安装后可删除解压目录。",
        "自定义安装目录可通过 DSH_APP_DIR 指定。" + ("请指向 .app 文件。" if mac else "请指向包含 DeepSeek Harness.exe 的文件夹。"),
        "下载页 https://aihub.jianxindata.com/downloads/",
    ])
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        add(z, folder + script, launcher.encode(), 0o755 if mac else 0o644)
        add(z, folder + "dsh-market-installer/install.cjs", helper)
        add(z, folder + "dsh-market-installer/" + tarball.name, payload)
        add(z, folder + "dsh-market-installer/" + login.name, login_data)
        add(z, folder + "README.txt", instructions.encode("utf-8-sig"))
    data = buf.getvalue()
    return f"DSH-Market-{version}-{platform}-{sha256(data)[:12]}.zip", data


def section(items, version):
    cards = [BEGIN]
    for key, title, button, text in [
        ("win", "Windows", "下载 Windows 安装包", "右键 ZIP 选择「全部解压」，双击 install-dsh-market.cmd。"),
        ("mac", "macOS", "下载 Mac 安装包", "Apple 芯片和 Intel Mac 通用。解压 ZIP 后双击 install-dsh-market.command。"),
    ]:
        filename, data = items[key]
        cards.append(f'''    <article><div class="release"><div><h2>企业插件市场 · {title}</h2>
        <p class="meta">版本 {version} · 官方 DeepSeek Harness 桌面端 · ZIP · {len(data)/1024:.0f} KiB</p></div>
        <a class="download" href="files/{filename}" download>{button}</a></div>
        <p class="instructions">首次使用请先打开一次客户端，再完全退出。{text}安装完成后重新打开客户端，选择左侧「企业插件市场」。</p>
        <p class="note">首次使用会同时安装企业登录和插件市场。升级时保留本机较高版本。</p>
        <details><summary>查看 SHA-256 校验值</summary><code>{sha256(data)}</code></details></article>''')
    filename, data = items["tgz"]
    cards.append(f'''    <article><div class="release"><div><h2>企业插件市场 · 独立插件</h2>
        <p class="meta">版本 {version} · Windows 和 macOS 通用 · {len(data)/1024:.0f} KiB</p></div>
        <a class="download" href="files/{filename}" download>下载 TGZ 插件包</a></div>
        <p class="instructions">适用于手动安装或企业分发。使用上方一键安装包时无需单独下载。</p>
        <details><summary>查看 SHA-256 校验值</summary><code>{sha256(data)}</code></details></article>''')
    return "\n".join(cards + [END])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--page", type=Path, help="Existing download index, preserved outside the market section")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    helper = (HERE / "install.cjs").read_bytes()
    version = re.search(rb"const version = '(\d+\.\d+\.\d+)'", helper)[1].decode()
    digest = re.search(rb"const digest = '([0-9a-f]{64})'", helper)[1].decode()
    tarball = PACKAGES / f"dsh-enterprise-market-{version}.tgz"
    data = tarball.read_bytes()
    if sha256(data) != digest:
        raise SystemExit("The release archive differs from the pinned SHA-256.")
    with tarfile.open(tarball, "r:gz") as tgz:
        pkg = json.load(tgz.extractfile("package/package.json"))
        if pkg.get("name") != "dsh-enterprise-market" or pkg.get("version") != version or not pkg.get("dsh", {}).get("bundle"):
            raise SystemExit("Invalid DSH market archive")
    out = args.output or PACKAGES / ("DSH-Market-" + version)
    out.mkdir(parents=True, exist_ok=True)
    login_version = re.search(rb"const loginVersion = '([0-9.]+)'", helper)[1].decode()
    login_digest = re.search(rb"const loginDigest = '([0-9a-f]{64})'", helper)[1].decode()
    login = PACKAGES / f"wxg-prc-cpg-dsh-enterprise-login-{login_version}.tgz"
    login_data = login.read_bytes()
    if sha256(login_data) != login_digest:
        raise SystemExit("Login archive checksum mismatch")
    with tarfile.open(login, "r:gz") as tgz:
        pkg = json.load(tgz.extractfile("package/package.json"))
        if (pkg.get("name") != "@wxg-prc-cpg/dsh-enterprise-login" or pkg.get("version") != login_version
                or not pkg.get("dsh", {}).get("bundle")):
            raise SystemExit("Invalid login archive")
    items = {p: installer(p, version, tarball, data, helper, login, login_data, login_version) for p in ("mac", "win")}
    items["tgz"] = tarball.name, data
    for filename, payload in items.values():
        (out / filename).write_bytes(payload)
    sums = "".join(sha256(content) + "  " + file + "\n" for file, content in items.values())
    (out / "SHA256SUMS").write_text(sums, encoding="ascii")
    if args.page:
        original = args.page.read_text(encoding="utf-8")
        if original.count(BEGIN) == 1 and original.count(END) == 1:
            start, stop = original.index(BEGIN), original.index(END) + len(END)
        else:
            start = original.index("<article><div class=\"release\"><div><h2>企业插件商店 · macOS</h2>")
            stop = original.index("</article>", start) + len("</article>")
        updated = original[:start] + section(items, version) + original[stop:]
        (out / "index.html").write_text(updated, encoding="utf-8")
    print(sums, end="")


if __name__ == "__main__":
    main()
