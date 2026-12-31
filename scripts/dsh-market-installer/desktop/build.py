"""Build self-contained enterprise installers from the signed DSH releases on macOS."""
import argparse
import base64
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent
PACKAGES = TOOLS.parents[1] / 'packages'
# DSH stable feeds for Apple Silicon and Windows. Intel's only feed is nightly.
CLIENTS = {
    'mac-arm64': ('0.4.0-rc.2', 'stable/', 'vhixFul9dJwume91+qVjCuwTPwIOwG9G9Bovyvgkmw05fFsemAiXM4/cHZAkOWDSlFcAO/Ovi9sCrjSQcyf/lg=='),
    'mac-x64': ('0.2.1-rc.4', '', 'QGjNHmZbT7ZG6i/laeUYvoZ0yc/uypdnCr6rOzCSJrgIPQOvq1523CBdrFpmcvoSF4E6URAW3yV+h54JF3UhaA=='),
    'win-x64': ('0.4.0-rc.2', 'stable/', 'UrTaI7TfAHenK88covf2IoxVvFjFnkfbeoSuFQjeGm+0EDhT75WalmYPaPDjt78afMMyEG87qJ/MZHF+5zbRVA=='),
}
DEPS = {
    'js-yaml': ('4.3.2', 'SFNOvSJ+Dgf/9An904Yx+CgSlIPCkIpao4qo51lpee25TIRejdH3rhR4EZMGoNx3/TP3O+wzWuiTFl4sqbltzA=='),
    'argparse': ('2.0.1', '8+9WqebbFzpX9OR+Wa6O29asIogeRMzcGtAINdpMHHyAg10f05aSFVBbcEqGf/PXw1EjAZ+q2/bEBg3DvurK3Q=='),
}


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def digest(file, kind='sha256'):
    h = hashlib.new(kind)
    with file.open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''):
            h.update(chunk)
    return h


def download(cache, url, integrity):
    cache.mkdir(parents=True, exist_ok=True)
    target = cache / url.split('/')[-1]
    if not target.is_file():
        temp = target.with_suffix('.part')
        run('curl', '--proto', '=https', '-fsSL', '--connect-timeout', '10', '--max-time', '600',
            '--retry', '2', '-o', temp, url)
        if digest(temp, 'sha512').digest() != base64.b64decode(integrity):
            raise ValueError(f'SHA-512 mismatch for {temp}')
        temp.replace(target)
    elif digest(target, 'sha512').digest() != base64.b64decode(integrity):
        raise ValueError(f'SHA-512 mismatch for {target}')
    return target


def client(cache, platform):
    version, channel, integrity = CLIENTS[platform]
    ext = 'exe' if platform == 'win-x64' else 'zip'
    url = f'https://download.deepseek.com/dsh-desk/bin/{platform}/{channel}deepseek-harness-{version}-{platform}.{ext}'
    return download(cache, url, integrity)


def bundle_market(source, target, cache):
    # Keep the published plugin code intact. npm's bundleDependencies allows pnpm
    # to install both transitive dependencies without a registry on first use.
    parts = {'': source}
    for dep, (version, integrity) in DEPS.items():
        parts['node_modules/' + dep + '/'] = download(
            cache / 'upstream', f'https://registry.npmjs.org/{dep}/-/{dep}-{version}.tgz', integrity)
    with target.open('wb') as handle, gzip.GzipFile(filename='', fileobj=handle, mode='wb', mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode='w') as out:
            for prefix, archive in parts.items():
                with tarfile.open(archive) as tgz:
                    for entry in tgz:
                        if entry.isdir():
                            continue
                        if not entry.isfile() or not entry.name.startswith('package/') or '..' in Path(entry.name).parts:
                            raise ValueError(entry.name)
                        data = tgz.extractfile(entry).read()
                        if not prefix and entry.name == 'package/package.json':
                            meta = json.loads(data)
                            if meta['dependencies'] != {'js-yaml': DEPS['js-yaml'][0]}:
                                raise ValueError('Review desktop dependencies before rebuilding')
                            meta['bundleDependencies'] = ['js-yaml']
                            data = (json.dumps(meta, ensure_ascii=False, indent=2) + '\n').encode()
                        item = tarfile.TarInfo('package/' + prefix + entry.name.removeprefix('package/'))
                        item.mode = entry.mode & 0o755
                        item.size = len(data)
                        out.addfile(item, io.BytesIO(data))


def plugins(cache, dest):
    dest.mkdir(parents=True, exist_ok=True)
    helper = (TOOLS/'install.cjs').read_text()
    def pin(name):
        return re.search(r"const " + name + r" = '([^']+)'", helper)[1]
    market = PACKAGES/f"dsh-enterprise-market-{pin('version')}.tgz"
    login = PACKAGES/f"wxg-prc-cpg-dsh-enterprise-login-{pin('loginVersion')}.tgz"
    if digest(market).hexdigest() != pin('digest') or digest(login).hexdigest() != pin('loginDigest'):
        raise ValueError('Plugin digest mismatch')
    bundle_market(market, dest/market.name, cache)
    patched = helper.replace(pin('digest'), digest(dest/market.name).hexdigest())
    (dest/'install.cjs').write_text(patched)
    shutil.copyfile(login, dest/login.name)
    shutil.copyfile(HERE/'bootstrap.cjs', dest/'bootstrap.cjs')
    return pin('version'), pin('loginVersion')


def mac(cache, work, shared, output):
    volume = work/'volume'
    app = volume/'安装企业 DSH.app'
    res = app/'Contents/Resources'
    exe = app/'Contents/MacOS/InstallDSH'
    exe.parent.mkdir(parents=True)
    shutil.copytree(shared, res)
    for platform in ['mac-arm64','mac-x64']:
        src = client(cache, platform)
        shutil.copyfile(src, res/(platform + '.zip'))
    iconset = work/'JX.iconset'
    iconset.mkdir()
    icon = TOOLS/'downloads/jx.png'
    for size in [16,32,128,256,512]:
        for factor, label in [(1, ''), (2, '@2x')]:
            run('sips', '-z', str(size*factor), str(size*factor), icon,
                '--out', iconset/f'icon_{size}x{size}{label}.png', stdout=subprocess.DEVNULL)
    run('iconutil', '-c', 'icns', '-o', res/'JX.icns', iconset)
    meta = dict(CFBundleName='安装企业 DSH', CFBundleIdentifier='com.jianxindata.dsh.installer',
                CFBundleExecutable=exe.name, CFBundleIconFile='JX', CFBundlePackageType='APPL',
                CFBundleVersion='1', CFBundleShortVersionString='1.0', LSMinimumSystemVersion='13.0',
                NSHighResolutionCapable=True, CFBundleDevelopmentRegion='zh_CN')
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(meta))
    slices = []
    for arch in ['arm64','x86_64']:
        binary = work/arch
        run('xcrun', 'swiftc', '-O', '-target', arch+'-apple-macos13.0',
            '-framework', 'AppKit', HERE/'Install.swift', '-o', binary)
        slices.append(binary)
    run('lipo', '-create', *slices, '-output', exe)
    run('codesign', '--force', '--sign', '-', '--timestamp=none', app)
    run('codesign', '--verify', '--strict', app)
    run('hdiutil','create','-quiet','-fs','HFS+','-format','UDRO','-volname','企业 DSH 安装程序',
        '-srcfolder',volume,output)
    run('hdiutil','verify','-quiet',output)


def windows(cache, work, shared, output):
    upstream = client(cache, 'win-x64')
    nsis = Path(os.environ.get('NSISDIR',Path.home()/'Library/Caches/electron-builder/nsis/nsis-3.0.4.1'))
    compiler = nsis/'mac/makensis'
    run(compiler, '-V2', '-INPUTCHARSET', 'UTF8', '-DOUT='+str(output),
        '-DSOURCE='+str(upstream), '-DPLUGINS='+str(shared), HERE/'install.nsi',
        env={**os.environ, 'NSISDIR':str(nsis)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=['windows','mac','plugins','all'])
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=PACKAGES/'DSH-Desktop-0.4.0-rc.2')
    args = parser.parse_args()
    cache = args.cache.resolve()
    cache.mkdir(parents=True, exist_ok=True)
    out = args.output.resolve()
    out.mkdir(parents=True,exist_ok=True)
    if args.target == 'plugins':
        plugins(cache, out)
        return
    with tempfile.TemporaryDirectory(dir=cache, prefix='build-') as tmp:
        work = Path(tmp)
        shared = work/'plugins'
        market, login = plugins(cache, shared)
        for key, build, ext, platform in [('windows',windows,'exe','win-x64'), ('mac',mac,'dmg','mac-universal')]:
            if args.target not in (key, 'all'):
                continue
            artifact = work/('DSH.'+ext)
            build(cache, work, shared, artifact)
            sha = digest(artifact).hexdigest()
            name = f'DSH-Enterprise-{platform}-{sha[:12]}.{ext}'
            shutil.move(artifact,out/name)
            print(sha, name, flush=True)
            meta = dict(name=name,sha256=sha,size=(out/name).stat().st_size,market=market,login=login,
                        clients={k:v[0] for k,v in CLIENTS.items() if k.startswith(platform.split('-')[0])})
            (out/(key+'.json')).write_text(json.dumps(meta,indent=2)+'\n')
        if args.target == 'all':
            entries = [json.loads((out/(key + '.json')).read_text()) for key in ('mac', 'windows')]
            (out/'SHA256SUMS').write_text(''.join(item['sha256']+'  '+item['name']+'\n' for item in entries))


if __name__ == '__main__':
    main()
