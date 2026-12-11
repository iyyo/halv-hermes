"""Read a CAD input from stdin and return the checked deliverables as a ZIP."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def main() -> None:
    """Run the shared drafting entry point with temporary, private file paths."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=('manifest', 'recipe'))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temporary:
        workspace = Path(temporary)
        source = workspace / 'input.json'
        drawing = workspace / 'output'
        with source.open('wb') as input_file:
            shutil.copyfileobj(sys.stdin.buffer, input_file)
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name('draft_dxf.py')),
             str(source), str(drawing), '--kind', args.kind],
            stdout=sys.stderr,
            check=False,
        )
        if result.returncode:
            raise SystemExit(result.returncode)
        archive = workspace / 'output.zip'
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as output:
            for filename in ('drawing.dxf', 'audit.json'):
                output.write(drawing / filename, filename)
        if archive.stat().st_size > 16 * 1024 * 1024:
            raise SystemExit('CAD archive exceeds 16 MiB.')
        with archive.open('rb') as output_file:
            shutil.copyfileobj(output_file, sys.stdout.buffer)


if __name__ == '__main__':
    main()
