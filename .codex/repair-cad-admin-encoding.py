"""Repair reversible MySQL latin1 import damage in CAD admin labels. Author wwj."""
import os
import shlex

import paramiko


columns = {
    'sys_menu': ('menu_id', 'menu_name', 'remark'),
    'sys_user': ('user_id', 'nick_name', 'remark'),
    'sys_role': ('role_id', 'role_name', 'remark'),
    'sys_dept': ('dept_id', 'dept_name'),
    'sys_post': ('post_id', 'post_name', 'remark'),
    'sys_config': ('config_id', 'config_name', 'config_value', 'remark'),
    'sys_dict_type': ('dict_id', 'dict_name', 'remark'),
    'sys_dict_data': ('dict_code', 'dict_label', 'dict_value', 'remark'),
    'sys_notice': ('notice_id', 'notice_title', 'remark'),
}
docker = '/opt/data/halv-isolated-5030dfc3/runtime/docker/docker'
socket = '/opt/data/halv-isolated-5030dfc3/runtime/docker.sock'
client = paramiko.SSHClient()
client.load_system_host_keys()
client.connect('49.232.56.91', username='root', password=os.environ['CAD_DEPLOY_PASSWORD'],
               look_for_keys=False, allow_agent=False, timeout=10)


def mysql(sql):
    command = 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --default-character-set=utf8mb4 -uroot -BN halv_cad'
    input_stream, output, error = client.exec_command(
        f'{docker} -H unix://{socket} exec -i halv-cad-db-1 sh -c {shlex.quote(command)}', timeout=25)
    input_stream.write(sql)
    input_stream.channel.shutdown_write()
    result = output.read().decode('utf-8')
    if output.channel.recv_exit_status():
        raise RuntimeError(error.read().decode('utf-8'))
    return result


def recover(value):
    original = bytes.fromhex(value).decode('utf-8')
    try:
        data = bytes(ord(char) if ord(char) in (129, 141, 143, 144, 157)
                     else char.encode('cp1252')[0] for char in original)
        restored = data.decode('utf-8')
    except UnicodeError:
        return None
    if original != restored and any('\u4e00' <= char <= '\u9fff' for char in restored):
        return restored.encode('utf-8').hex()
    return None


updates = []
rollback = []
for table, (key, *fields) in columns.items():
    changes = 0
    for field in fields:
        result = mysql(f'SELECT {key}, HEX({field}) FROM {table};')
        for line in result.splitlines():
            row, before = line.split('\t')
            after = recover(before) if before and before != 'NULL' else None
            if after:
                clause = f'UPDATE {table} SET {field}=0x'
                condition = f' WHERE {key}={int(row)} AND HEX({field})='
                updates.append(f"{clause}{after}{condition}'{before.upper()}';")
                rollback.append(f"{clause}{before}{condition}'{after.upper()}';")
                changes += 1
    print(table, changes)
if os.environ.get('CAD_ENCODING_APPLY') == '1' and updates:
    with client.open_sftp() as sftp:
        with sftp.open('/opt/halv-cad/manual-backup/admin-encoding-rollback.sql', 'wxb') as file:
            file.write(('START TRANSACTION;\n' + '\n'.join(rollback) + '\nCOMMIT;\n').encode())
    mysql('START TRANSACTION;\n' + '\n'.join(updates) + '\nCOMMIT;')
    print('Applied', len(updates), 'fields')
    print(mysql('SELECT menu_id, menu_name FROM sys_menu WHERE parent_id=0; SELECT nick_name FROM sys_user WHERE user_id=1;'))
client.close()
