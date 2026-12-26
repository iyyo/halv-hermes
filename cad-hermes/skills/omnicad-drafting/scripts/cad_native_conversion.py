"""Convert DXF with the installed AutoCAD 2019 core engine."""

import os
import argparse
from pathlib import Path
import re
import subprocess


def autocad_2019_console() -> Path | None:
    if os.name != 'nt':
        return None
    import winreg

    try:
        release = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                 r'SOFTWARE\Autodesk\AutoCAD\R23.0',
                                 access=winreg.KEY_READ | winreg.KEY_WOW64_64KEY)
    except FileNotFoundError:
        return None
    with release:
        for index in range(winreg.QueryInfoKey(release)[0]):
            with winreg.OpenKey(release, winreg.EnumKey(release, index)) as product:
                try:
                    location = winreg.QueryValueEx(product, 'AcadLocation')[0]
                except FileNotFoundError:
                    continue
                console = Path(location) / 'accoreconsole.exe'
                if console.is_file():
                    return console
    return None


def convert_native(console: Path, source: Path, target: Path, *, fit_sheet: bool = False) -> None:
    script = target.parent / 'convert-native.scr'
    native_output = target.parent / 'native-output.dwg'
    script.write_text('\n'.join([
        '_FILEDIA', '0', '_DXFIN', f'"{source.as_posix()}"',
        '_AUDIT', '_N', *(['_ZOOM', '_Extents'] if fit_sheet else []),
        '_SAVEAS', '_2018', f'"{native_output.as_posix()}"',
        '_QUIT', '_Y', '',
    ]), encoding='utf-8-sig')
    result = subprocess.run([str(console), '/s', str(script), '/l', 'en-US'],
                            capture_output=True, timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    log = result.stdout.decode('utf-16le', errors='replace')
    (target.parent / 'native-conversion.log').write_text(log, encoding='utf-8')
    audit_errors = re.findall(r'(?:共发现\s*|Total errors found\s*)(\d+)', log, re.IGNORECASE)
    if result.returncode or not native_output.is_file() or any(int(count) for count in audit_errors):
        raise RuntimeError(f'AutoCAD 2019 native conversion failed: {log[-1500:]}')
    native_output.rename(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--converter', required=True)
    parser.add_argument('--fit-sheet', action='store_true')
    args = parser.parse_args()
    console = autocad_2019_console()
    if console:
        convert_native(console, args.source, args.target, fit_sheet=args.fit_sheet)
    else:
        subprocess.run([args.converter, '-o', str(args.target), str(args.source)],
                       check=True, timeout=40)
