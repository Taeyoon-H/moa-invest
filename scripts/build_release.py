"""Create reviewed local archives only. Never upload, register or publish anything."""
from __future__ import annotations
import base64
import hashlib
import json
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts.check_public_tree import violations

EXTENSION_ORIGIN = 'chrome-extension://kidibaplcnnchoajokdjnalihnlhhibl'
EXTENSION_FILES = '''manifest.json background.js protocol.js resolver.js toss.js moa.js
popup.html popup.js popup.css sidepanel.html sidepanel.js sidepanel.css worker.mjs sentiment.mjs
trading/ledger.mjs trading/broker.mjs trading/service.mjs trading/decimal.mjs
desk.html desk.js desk.css theme.js panel-bridge.js options.html guide.css demo.html demo.js
icons/moa-16.png icons/moa-32.png icons/moa-48.png icons/moa-128.png'''.split()


def extension_id(public_key):
    digest = hashlib.sha256(base64.b64decode(public_key, validate=True)).hexdigest()[:32]
    return ''.join(chr(ord('a') + int(c, 16)) for c in digest)


def checked_extension(root):
    folder = root / 'browser_extension'
    manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))
    origin = 'chrome-extension://' + extension_id(manifest['key'])
    if origin != EXTENSION_ORIGIN:
        raise ValueError('Extension identity mismatch')
    if set(manifest['permissions']) != {'storage', 'sidePanel'}:
        raise ValueError('Review changed permissions before packaging')
    expected = {'https://tossinvest.com/*', 'https://www.tossinvest.com/*', 'https://wts-info-api.tossinvest.com/*', 'https://openapi.tossinvest.com/*', 'https://production.dataviz.cnn.io/*'}
    if set(manifest['host_permissions']) != expected or manifest.get('externally_connectable') or manifest.get('web_accessible_resources'):
        raise ValueError('Review changed host/message permissions before packaging')
    result = {}
    for name in EXTENSION_FILES:
        path = folder / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing or linked extension asset: ' + name)
        blob = path.read_bytes()
        if violations('browser_extension/' + name, blob):
            raise ValueError('Publication guard rejected extension asset: ' + name)
        result[name] = blob
    return manifest['version'], result


def zip_bytes(path, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, blob in sorted(files.items()):
            # Stable metadata; archives contain only explicitly selected bytes.
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, blob)


def main():
    version, files = checked_extension(ROOT)
    output = ROOT / 'dist'
    output.mkdir(exist_ok=True)
    path = output / f'moa-chrome-{version}.zip'
    zip_bytes(path, files)
    checksum = hashlib.sha256(path.read_bytes()).hexdigest() + '  ' + path.name + '\n'
    (output / 'SHA256SUMS.txt').write_text(checksum, encoding='ascii')
    print(checksum, end='')


if __name__ == '__main__':
    main()
