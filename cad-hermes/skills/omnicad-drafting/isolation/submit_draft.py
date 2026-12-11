"""Submit one CAD task without mounting host directories in the container."""

import argparse
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


def container_command(image: str, kind: str) -> list[str]:
    """Build the fixed invocation shared by the CLI and the development service."""
    return ['docker', 'run', '--rm', '-i', '--pull=never', '--network=none',
            '--memory=512m', '--cpus=1', '--pids-limit=64',
            '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--user=65534:65534', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
            '--entrypoint=python', '--', image, '/opt/halv/run_draft.py', kind]


def main() -> None:
    """Publish the two validated deliverables in a new directory."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image')
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--kind', required=True, choices=('manifest', 'recipe'))
    args = parser.parse_args()

    output = args.output.absolute()
    if output.exists():
        raise SystemExit(f'Output directory already exists: {output}')

    with tempfile.TemporaryFile() as archive:
        with args.input.open('rb') as source:
            token = os.environ.get('HALV_CAD_DRAFT_TOKEN')
            if token:
                body = source.read(2 * 1024 * 1024 + 1)
                if len(body) > 2 * 1024 * 1024:
                    raise SystemExit('CAD input exceeds 2 MiB.')
                connection = HTTPConnection('127.0.0.1', 19611, timeout=105)
                try:
                    connection.request('POST', f'/{args.kind}', body, headers={
                        'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                    })
                    with connection.getresponse() as response:
                        if response.status != 200:
                            raise SystemExit(f'CAD service returned HTTP {response.status}.')
                        shutil.copyfileobj(response, archive)
                finally:
                    connection.close()
            else:
                subprocess.run(container_command(args.image, args.kind), stdin=source,
                               stdout=archive, check=True)
        archive.seek(0)
        with zipfile.ZipFile(archive) as result:
            trace = json.loads(result.read('audit.json'))['trace']
            if not trace['checks_clear']:
                raise SystemExit('Isolated DXF checks failed.')
            with tempfile.TemporaryDirectory(prefix='.halv-draft-', dir=output.parent) as temporary:
                deliverables = Path(temporary) / 'deliverables'
                deliverables.mkdir()
                for name in ('drawing.dxf', 'audit.json'):
                    with result.open(name) as source, (deliverables / name).open('xb') as destination:
                        shutil.copyfileobj(source, destination)
                deliverables.rename(output)

    print(json.dumps({
        'Drawing': str(output / 'drawing.dxf'),
        'Audit': str(output / 'audit.json'),
        'ReleaseReady': trace['release_ready_by_manifest'],
        'BlockingRequirements': trace['blocking_requirements'],
        'MissingFormats': trace['missing_formats'],
    }))


if __name__ == '__main__':
    main()
