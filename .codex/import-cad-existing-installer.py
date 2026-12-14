"""Import the existing Windows installer into the managed download list. Author wwj."""
import os
import shlex

import paramiko

client = paramiko.SSHClient()
client.load_system_host_keys()
client.connect('49.232.56.91', username='root', password=os.environ['CAD_DEPLOY_PASSWORD'],
               look_for_keys=False, allow_agent=False, timeout=10)
docker = ('/opt/data/halv-isolated-5030dfc3/runtime/docker/docker '
          '-H unix:///opt/data/halv-isolated-5030dfc3/runtime/docker.sock ')
version = '0.2.3-alpha.4'
source = f'/opt/halv-cad/manual-download/halv-cad-manual-{version}-win-x64-unsigned.exe'
name = f'halv-cad-{version}-5b55e450-2ea5-4ed1-ab01-a8d0e49800e0.exe'
directory = '/opt/data/halv-isolated-5030dfc3/runtime/data/volumes/halv-cad_uploads/_data/desktop-installers'


def run(command):
    _, output, error = client.exec_command(command, timeout=15)
    result = output.read().decode().strip()
    if output.channel.recv_exit_status():
        raise RuntimeError(error.read().decode())
    return result


checksum = run(f'openssl dgst -sha512 -binary {source} | openssl base64 -A')
size = int(run(f'stat -c %s {source}'))
assert len(checksum) == 88 and size > 0
run(f'mkdir -p {directory} && cp -n {source} {directory}/{name}')
url = f'http://49.232.56.91:18086/profile/desktop-installers/{name}'
sql = (
    'INSERT INTO cad_desktop_release(version, installer_url, sha512, size_bytes, author) '
    f"SELECT '{version}', '{url}', '{checksum}', {size}, 'admin' "
    f"WHERE NOT EXISTS (SELECT 1 FROM cad_desktop_release WHERE version='{version}');"
)
run(docker + 'exec halv-cad-db-1 sh -c ' + shlex.quote(
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N halv_cad -e ' + shlex.quote(sql)))
print(url)
client.close()
