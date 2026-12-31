"""Render the preview or the static /downloads/ page without uploading anything."""
import argparse
import base64
import hashlib
import io
import json
import re
import zipfile
from pathlib import Path
from string import Template

HERE = Path(__file__).resolve().parent
DOWNLOADS = "https://aihub.jianxindata.com/downloads/files/"


def image(name):
    asset = HERE / name
    payload = base64.b64encode(asset.read_bytes()).decode("ascii")
    return f"data:image/{asset.suffix[1:]};base64,{payload}"


def market_files(release, download_base=DOWNLOADS):
    version = release.name.removeprefix("DSH-Market-")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("请选择已生成的 DSH-Market-版本号 目录")
    values = {"version": version}
    checksums = (release / "SHA256SUMS").read_text(encoding="ascii")
    for line in checksums.splitlines():
        digest, name = line.split()
        if not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError("无效的 SHA-256 校验值")
        names = {
            f"DSH-Market-{version}-win-{digest[:12]}.zip": "win",
            f"DSH-Market-{version}-mac-{digest[:12]}.zip": "mac",
            f"dsh-enterprise-market-{version}.tgz": "tgz",
        }
        key = names.get(name)
        if not key or key + "_url" in values:
            raise ValueError(f"发布清单中的文件名不符合预期或重复出现，{name}")
        data = (release / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"发布文件与校验值不匹配，{name}")
        if key in ("mac", "win"):
            with zipfile.ZipFile(io.BytesIO(data)) as bundle:
                versions = [
                    match[1] for path in bundle.namelist()
                    if (match := re.fullmatch(
                        r"[^/]+/dsh-market-installer/wxg-prc-cpg-dsh-enterprise-login-(\d+\.\d+\.\d+)\.tgz", path))
                ]
            if len(versions) != 1 or values.setdefault("login_version", versions[0]) != versions[0]:
                raise ValueError(f"安装包中的企业登录插件缺失或版本不一致，{name}")
        values[key + "_url"] = download_base + name
        values[key + "_sha"] = digest
        values[key + "_size"] = f"{len(data) / 1024:.0f} KiB"
    return values


def desktop_files(release, download_base):
    mac = json.loads((release / "mac.json").read_text())
    windows = json.loads((release / "windows.json").read_text())
    market = mac["market"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", market):
        raise ValueError("市场版本号无效")
    values = market_files(release.parent / ("DSH-Market-" + market), download_base)
    for key, meta, platform, suffix in (
        ("mac", mac, "mac-universal", "dmg"), ("win", windows, "win-x64", "exe")
    ):
        if meta["market"] != market or meta["login"] != values["login_version"]:
            raise ValueError(f"{platform} 的内置插件版本不一致")
        name = f"DSH-Enterprise-{platform}-{meta['sha256'][:12]}.{suffix}"
        if name != meta["name"] or not re.fullmatch("[a-f0-9]{64}", meta["sha256"]):
            raise ValueError(f"{platform} 安装包名称无效")
        file = release / name
        with file.open("rb") as handle:
            actual = hashlib.file_digest(handle, "sha256").hexdigest()
        if actual != meta["sha256"] or file.stat().st_size != meta["size"]:
            raise ValueError(f"{name} 校验失败")
        values[key + "_plugins_url"] = values[key + "_url"]
        values[key + "_url"] = download_base + name
        values[key + "_sha"] = actual
        values[key + "_size"] = f"{meta['size'] / (1024 ** 2):.0f} MiB"
    values["win_version"] = windows["clients"]["win-x64"]
    values["mac_version"] = mac["clients"]["mac-arm64"]
    values["intel_version"] = mac["clients"]["mac-x64"]
    return values


def render(release, *, site=False):
    # Hosted pages share their host with the files. A preview opened from disk
    # needs the full public address instead.
    download_base = "files/" if site else DOWNLOADS
    page = Template((HERE / "page.html").read_text(encoding="utf-8"))
    return page.substitute(
        desktop_files(release, download_base),
        styles=(HERE / "style.css").read_text(encoding="utf-8"),
        scripts=(HERE / "page.js").read_text(encoding="utf-8"),
        icons=(HERE / "icons.svg").read_text(encoding="utf-8"),
        logo=image("jx.png"),
        illustration=image("dsh.webp"),
        marketplace=image("market.webp"),
        apk_url=download_base + "dsh-mobile-android-v0.8.9.apk",
        apk_qr=image("android-v0.8.9.png"),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path, help="packages/DSH-Desktop-<version>")
    parser.add_argument("--site", action="store_true", help="生成用于 /downloads/ 的 site/index.html，保留现有安装包")
    args = parser.parse_args()
    output = args.release / ("site/index.html" if args.site else "preview.html")
    data = render(args.release, site=args.site)
    output.parent.mkdir(exist_ok=True)
    output.write_text(data, encoding="utf-8")
    print(output.resolve())
