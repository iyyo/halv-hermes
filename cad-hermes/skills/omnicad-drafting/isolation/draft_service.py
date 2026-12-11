"""Serve the fixed CAD container operation on loopback for local development."""

from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
import os
import subprocess

from submit_draft import container_command


class DraftRequest(BaseHTTPRequestHandler):
    """Accept one authenticated JSON input and return the generated ZIP."""

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(10)

    def do_POST(self) -> None:
        if not compare_digest(self.headers.get('Authorization', '').encode(), authorization):
            self.send_error(401)
            return
        kind = {'/recipe': 'recipe', '/manifest': 'manifest'}.get(self.path)
        if kind is None:
            self.send_error(404)
            return
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            self.send_error(411)
            return
        if not 0 < size <= 2 * 1024 * 1024:
            self.send_error(413)
            return
        try:
            payload = self.rfile.read(size)
            if len(payload) != size:
                self.send_error(400, 'Incomplete CAD input')
                return
            result = subprocess.run(container_command(image, kind), input=payload,
                                    stdout=subprocess.PIPE, timeout=90, check=True)
        except (OSError, subprocess.SubprocessError):
            self.send_error(502, 'CAD container failed')
            return
        self.send_response(200)
        self.send_header('Content-Type', 'application/zip')
        self.send_header('Content-Length', str(len(result.stdout)))
        self.end_headers()
        self.wfile.write(result.stdout)


if __name__ == '__main__':
    image = os.environ['HALV_CAD_DRAFT_IMAGE']
    secret = os.environ['HALV_CAD_DRAFT_TOKEN']
    if len(secret) < 32:
        raise SystemExit('HALV_CAD_DRAFT_TOKEN must contain at least 32 characters.')
    authorization = f'Bearer {secret}'.encode()
    with HTTPServer(('127.0.0.1', 19611), DraftRequest) as server:
        server.serve_forever()
