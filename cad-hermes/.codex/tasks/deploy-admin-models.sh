#!/usr/bin/env bash
set -euo pipefail

base=/opt/cad-hermes-admin
archive=/root/cad-hermes-models.tar.gz
expected=fcb8e2ef6864d3e05af4ae21044789c8258e2414bfec8178ea9667724a4a385c
printf '%s  %s\n' "$expected" "$archive" | sha256sum --check
stage=$(mktemp -d "$base/.models-stage.XXXXXXXX")
backup=$(mktemp -d "$base/.models-backup.XXXXXXXX")
jar=ruoyi-admin/target/ruoyi-admin.jar
web=ruoyi-ui/dist
tar -xzf "$archive" -C "$stage"
test -s "$stage/$jar"
test -s "$stage/$web/index.html"
find "$stage/$web" -type d -exec chmod 0755 {} +
find "$stage/$web" -type f -exec chmod 0644 {} +
chmod 0644 "$stage/$jar"
mysql --defaults-extra-file=/root/.cad-hermes-mysql.cnf cad_hermes_admin <"$stage/sql/cad_hermes_models.sql"

systemctl stop cad-admin
rollback() {
    trap - ERR
    if test -f "$backup/ruoyi-admin.jar"; then mv -f "$backup/ruoyi-admin.jar" "$base/$jar"; fi
    if test -d "$backup/dist"; then
        if test -d "$base/$web"; then mv "$base/$web" "$backup/failed-dist"; fi
        mv "$backup/dist" "$base/$web"
    fi
    systemctl start cad-admin
}
trap 'rollback; exit 1' ERR
cp -p "$base/$jar" "$backup/ruoyi-admin.jar"
mv "$base/$web" "$backup/dist"
mv "$stage/$jar" "$base/$jar"
mv "$stage/$web" "$base/$web"
systemctl start cad-admin

for attempt in {1..60}; do
    status=$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/cad/desktop/models || true)
    if test "$status" = 403; then
        trap - ERR
        printf '新版已启动，备份位于 %s\n' "$backup"
        exit 0
    fi
    sleep 2
done
rollback
exit 1
