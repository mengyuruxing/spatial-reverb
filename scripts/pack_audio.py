"""Pack exactly the WAVs declared in zones.json plus available ambience clips."""
from pathlib import Path
import argparse
import hashlib
import json
import struct
import wave
import zlib

HERE = Path(__file__).resolve().parent
DEFAULT_PROJECT = HERE.parent
DEFAULT_RIR = Path(r'E:\aiwork\_scratch\music3d-probe\zones_v4')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=DEFAULT_PROJECT)
    parser.add_argument('--rir-dir', type=Path, default=DEFAULT_RIR)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    public = args.project / 'public' / 'audio'
    zones = json.loads((public / 'zones.json').read_text(encoding='utf-8'))
    entries = []
    for scene, data in zones.items():
        for zone in data['zones']:
            name = zone['file'].removesuffix('.wav')
            path = args.rir_dir / zone['file']
            if not path.is_file():
                raise SystemExit(f'缺少 RIR：{path}')
            data = path.read_bytes()
            entries.append((name, data))
            with wave.open(str(path), 'rb') as wav:
                duration = wav.getnframes() / wav.getframerate()
            if abs(zone['duration'] - duration) > 0.002:
                raise SystemExit(f'RIR 时长与清单不一致：{name}')
    raw_dir = args.project / 'assets' / 'audio-raw'
    for path in sorted(raw_dir.glob('*.wav')):
        entries.append((f'amb/{path.name}', path.read_bytes()))
    if any(name == 'demo' for name, _ in entries):
        raise SystemExit('默认音乐已移除，不应进入音频包')
    blobs = bytearray()
    directory = []
    for name, data in entries:
        directory.append((name, len(blobs), len(data)))
        blobs.extend(data)
    output = bytearray(b'RIRPKG01' + struct.pack('<I', len(directory)))
    for name, offset, size in directory:
        raw = name.encode('utf-8')
        output.extend(struct.pack('<H', len(raw)) + raw + struct.pack('<II', offset, size))
    output.extend(blobs)
    digest = hashlib.sha256(output).hexdigest()
    (public / 'pack-version.json').write_text(json.dumps({'sha256': digest, 'entries': len(entries)}, indent=2) + '\n', encoding='utf-8')
    out = args.output or public / 'pack.dat'
    out.write_bytes(output)
    out.with_suffix('.dat.z').write_bytes(zlib.compress(output, 9))
    print(f'PACK_SHA256 {digest}')
    print(f'entries={len(entries)} raw={len(output)} compressed={out.with_suffix(".dat.z").stat().st_size}')
    print('ambience=' + ', '.join(name for name, _ in entries if name.startswith('amb/')))


if __name__ == '__main__':
    main()
