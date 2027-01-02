"""Convert DXF with a configured or registered AutoCAD Core Console."""

import argparse
import ctypes
import os
from pathlib import Path
import re
import subprocess


_RELEASES = ('R26.0', 'R23.0')
_CONSOLE = 'accoreconsole.exe'


def _file_release(path: Path) -> str | None:
    """Read the fixed version resource without executing the candidate."""
    version = ctypes.WinDLL('version.dll', winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
    size = version.GetFileVersionInfoSizeW(str(path), None)
    if size <= 0:
        return None
    data = ctypes.create_string_buffer(size)
    if not version.GetFileVersionInfoW(str(path), 0, size, data):
        return None
    info = ctypes.POINTER(ctypes.c_uint32)()
    length = ctypes.c_uint()
    if not version.VerQueryValueW(data, '\\', ctypes.byref(info), ctypes.byref(length)):
        return None
    # VS_FIXEDFILEINFO begins with signature, structure version, dwFileVersionMS.
    if length.value < 12 or info[0] != 0xFEEF04BD:
        return None
    return f'R{info[2] >> 16}.{info[2] & 0xffff}'


def _valid_console(path: Path, releases: tuple[str, ...]) -> bool:
    if (path.name.lower() != _CONSOLE or not path.is_absolute()
            or not re.fullmatch(r'[A-Za-z]:', path.drive) or '..' in path.parts):
        return False
    try:
        return path.is_file() and path.resolve(strict=True) == path and _file_release(path) in releases
    except (OSError, RuntimeError, ValueError):
        return False


def _product_console(product, release: str) -> Path | None:
    import winreg

    for field in ('AcadLocation', 'InstallLocation'):
        try:
            location = winreg.QueryValueEx(product, field)[0]
        except OSError:
            continue
        if isinstance(location, str):
            console = Path(location) / _CONSOLE
            if _valid_console(console, (release,)):
                return console
    return None


def _registered_console(release: str) -> Path | None:
    import winreg

    access = winreg.KEY_READ | winreg.KEY_WOW64_64KEY
    try:
        key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, rf'SOFTWARE\Autodesk\AutoCAD\{release}', access=access)
        with key:
            for index in range(winreg.QueryInfoKey(key)[0]):
                try:
                    name = winreg.EnumKey(key, index)
                    if not name.upper().startswith('ACAD-'):
                        continue
                    with winreg.OpenKey(key, name, access=access) as product:
                        console = _product_console(product, release)
                except OSError:
                    continue
                if console:
                    return console
    except OSError:
        return None
    return None


def autocad_console() -> Path | None:
    if os.name != 'nt':
        return None
    configured = os.environ.get('HALV_CAD_ACCORECONSOLE')
    if configured:
        console = Path(configured)
        if not _valid_console(console, _RELEASES):
            raise ValueError('HALV_CAD_ACCORECONSOLE 须为本机 AutoCAD 2027 或 2019 的 accoreconsole.exe 绝对路径')
        return console
    for release in _RELEASES:
        console = _registered_console(release)
        if console:
            return console
    return None


# Existing drawing callers import this name.
autocad_2019_console = autocad_console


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
        raise RuntimeError(f'AutoCAD native conversion failed ({console}): {log[-1500:]}')
    native_output.rename(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--converter', required=True)
    parser.add_argument('--fit-sheet', action='store_true')
    args = parser.parse_args()
    console = autocad_console()
    if console:
        convert_native(console, args.source, args.target, fit_sheet=args.fit_sheet)
    else:
        subprocess.run([args.converter, '-o', str(args.target), str(args.source)],
                       check=True, timeout=40)
