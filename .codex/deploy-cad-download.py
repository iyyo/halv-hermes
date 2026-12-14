"""Deploy the manual download changes. Author wwj."""
import os
import tarfile
from pathlib import Path

import paramiko

root = Path(__file__).resolve().parent.parent
archive = root / '.codex/cad-download-dist.tar.gz'
with tarfile.open(archive, 'w:gz') as bundle:
    for file in (root / 'cad-hermes-admin/ruoyi-ui/dist').rglob('*'):
        if file.is_file():
            bundle.add(file, arcname=str(file.relative_to(root / 'cad-hermes-admin/ruoyi-ui/dist')))

client = paramiko.SSHClient()
client.load_system_host_keys()
client.connect('49.232.56.91', username='root', password=os.environ['CAD_DEPLOY_PASSWORD'],
               look_for_keys=False, allow_agent=False, timeout=15)


def run(command):
    _, output, error = client.exec_command(command, timeout=180)
    result = output.read().decode('utf-8', errors='replace')
    errors = error.read().decode('utf-8', errors='replace')
    print(result)
    print(errors)
    if output.channel.recv_exit_status():
        raise RuntimeError('Remote command failed')


docker = ('/opt/data/halv-isolated-5030dfc3/runtime/docker/docker '
          '-H unix:///opt/data/halv-isolated-5030dfc3/runtime/docker.sock ')
backup = '/opt/halv-cad/manual-backup/upload-control-20261214'
run(f'mkdir -p {backup} && cp -a /opt/halv-cad/ruoyi-admin.jar '
    f'/opt/halv-cad/nginx.conf /opt/halv-cad/dist {backup}/')
sftp = client.open_sftp()
for local, remote in [
    ('cad-hermes-admin/ruoyi-admin/target/ruoyi-admin.jar', 'ruoyi-admin.next.jar'),
    ('.codex/cad-download-dist.tar.gz', 'download-dist.next.tar.gz'),
    ('.codex/cad-download-nginx.conf', 'nginx.next.conf'),
    ('.codex/cad-download-index.html', 'public-index.next.html'),
]:
    sftp.put(str(root / local), '/opt/halv-cad/' + remote)
sftp.close()
run('cd /opt/halv-cad && mkdir -p dist/downloads && '
    'tar -xzf download-dist.next.tar.gz -C dist && '
    'cp public-index.next.html dist/public-index.html && '
    'mv ruoyi-admin.next.jar ruoyi-admin.jar && '
    'cat nginx.next.conf > nginx.conf')
run(docker + 'restart halv-cad-api-1')
run(docker + 'exec halv-cad-web-1 nginx -t && ' + docker + 'exec halv-cad-web-1 nginx -s reload')
client.close()
