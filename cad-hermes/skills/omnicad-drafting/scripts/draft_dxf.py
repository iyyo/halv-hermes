"""Generate and audit a DXF in a new output directory using the active interpreter."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


def run_stage(stage: str, *paths: str | Path, allowed: tuple[int, ...] = (0,)) -> None:
    """Run an OmniCAD command and keep its diagnostics separate from the result."""
    result = subprocess.run(
        [sys.executable, '-m', 'omnicad', stage, *(str(path) for path in paths)],
        stdout=sys.stderr,
        check=False,
    )
    if result.returncode not in allowed:
        raise SystemExit(f'OmniCAD {stage} exited with code {result.returncode}.')


def main() -> None:
    """Write the drawing and audit, then print their paths and release status as JSON."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--kind', required=True, choices=('manifest', 'recipe'))
    parser.add_argument('--review', type=Path)
    args = parser.parse_args()

    manifest = args.input.resolve(strict=True)
    review = ('--review', args.review.resolve(strict=True)) if args.review else ()
    output = args.output.resolve()
    output.mkdir()

    if args.kind == 'recipe':
        recipe, manifest = manifest, output / 'manifest.json'
        run_stage('mechanical', recipe, manifest)

    drawing = output / 'drawing.dxf'
    audit = output / 'audit.json'
    run_stage('build', manifest, drawing)
    run_stage('audit', manifest, drawing, '--report', audit, *review, allowed=(0, 2))
    trace = json.loads(audit.read_text(encoding='utf-8'))['trace']
    if not trace['checks_clear']:
        raise SystemExit(f'DXF checks failed. See {audit}.')

    print(json.dumps({
        'Drawing': str(drawing),
        'Audit': str(audit),
        'ReleaseReady': trace['release_ready_by_manifest'],
        'BlockingRequirements': trace['blocking_requirements'],
        'MissingFormats': trace['missing_formats'],
    }))


if __name__ == '__main__':
    main()
