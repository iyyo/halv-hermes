#!/usr/bin/env bash
set -euo pipefail

base=/opt/cad-hermes-admin
bundle=/root/cad-hermes-admin-deploy.tar.gz
test "$(stat -c %s "$bundle")" = 85411308
test "$(sha256sum "$bundle" | cut -d ' ' -f 1)" = 7632b1be583000a92b1bc04e929dacee018173cd49dc3d5247852300a33bf403
tar -tzf "$bundle" >/dev/null
test -z "$(ls -A /var/lib/mysql)"
command -v unzip
java --list-modules | grep jdk.compiler
install -d -m 0755 "$base" /var/log/nginx
install -d -o mysql -g mysql -m 0750 /var/log/mysql
tar -xzf "$bundle" -C "$base"
chmod 0755 "$base"
find "$base/ruoyi-admin" "$base/ruoyi-ui" -type d -exec chmod 0755 {} +
find "$base/ruoyi-admin" "$base/ruoyi-ui" -type f -exec chmod 0644 {} +
if ! id cad-admin >/dev/null 2>&1; then
    useradd --system --home-dir "$base" --shell /sbin/nologin cad-admin
fi
install -d -o cad-admin -g cad-admin -m 0750 /var/lib/cad-hermes-admin
install -d -m 0755 /home/ruoyi
install -d -o cad-admin -g cad-admin -m 0750 /home/ruoyi/logs

mysqld --initialize-insecure --user=mysql --datadir=/var/lib/mysql
systemd-run --unit=cad-mysql-bootstrap --property=User=mysql /usr/sbin/mysqld --skip-networking --mysqlx=OFF --socket=/var/lib/mysql/mysql.sock
for attempt in {1..60}; do
    if mysqladmin --socket=/var/lib/mysql/mysql.sock -uroot ping >/dev/null 2>&1; then break; fi
    sleep 1
done

umask 077
db_password=$(openssl rand -hex 24)
db_root_password=$(openssl rand -hex 24)
token_secret=$(openssl rand -hex 48)
admin_password=$(openssl rand -hex 16)
hash_dir=$(mktemp -d)
unzip -jq "$base/ruoyi-admin/target/ruoyi-admin.jar" 'BOOT-INF/lib/spring-security-crypto-*.jar' 'BOOT-INF/lib/commons-logging-*.jar' -d "$hash_dir"
cat >"$hash_dir/AdminHash.java" <<'JAVA'
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
class AdminHash {
    public static void main(String[] args) {
        System.out.print(new BCryptPasswordEncoder().encode(System.getenv("CAD_ADMIN_PASSWORD")));
    }
}
JAVA
admin_hash=$(CAD_ADMIN_PASSWORD="$admin_password" java -cp "$hash_dir/*" "$hash_dir/AdminHash.java")
test "${#admin_hash}" = 60
printf '[client]\nuser=root\npassword=%s\nsocket=/var/lib/mysql/mysql.sock\n' "$db_root_password" >/root/.cad-hermes-mysql.cnf
printf '%s\n' "$admin_password" >/root/.cad-hermes-admin-password
mysql --socket=/var/lib/mysql/mysql.sock -uroot <<SQL
ALTER USER 'root'@'localhost' IDENTIFIED BY '$db_root_password';
CREATE DATABASE cad_hermes_admin CHARACTER SET utf8mb4;
CREATE USER 'cad_admin'@'127.0.0.1' IDENTIFIED BY '$db_password';
GRANT ALL PRIVILEGES ON cad_hermes_admin.* TO 'cad_admin'@'127.0.0.1';
SQL
for schema in ry_20261117 quartz cad_hermes_desktop cad_hermes_desktop_menu; do
    mysql --defaults-extra-file=/root/.cad-hermes-mysql.cnf cad_hermes_admin <"$base/sql/$schema.sql"
done
mysql --defaults-extra-file=/root/.cad-hermes-mysql.cnf cad_hermes_admin <<SQL
UPDATE sys_user SET password='$admin_hash' WHERE user_name='admin';
UPDATE sys_user SET status='1' WHERE user_name<>'admin';
SQL
systemctl stop cad-mysql-bootstrap

cat >"$base/application-prod.yml" <<YAML
server:
  address: 127.0.0.1
ruoyi:
  profile: /var/lib/cad-hermes-admin
token:
  secret: $token_secret
spring:
  datasource:
    druid:
      master:
        url: jdbc:mysql://127.0.0.1:3306/cad_hermes_admin?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai
        username: cad_admin
        password: '$db_password'
      stat-view-servlet:
        enabled: false
  data:
    redis:
      host: 127.0.0.1
      port: 6379
      password: ''
YAML
chgrp cad-admin "$base/application-prod.yml"
chmod 0640 "$base/application-prod.yml"

cat >/etc/systemd/system/cad-admin-mysql.service <<'UNIT'
[Unit]
Description=CAD Hermes MySQL
[Service]
User=mysql
ExecStart=/usr/sbin/mysqld --bind-address=127.0.0.1 --mysqlx=OFF
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT

cat >/etc/systemd/system/cad-admin-redis.service <<'UNIT'
[Unit]
Description=CAD Hermes Redis
[Service]
User=redis
StateDirectory=cad-admin-redis
ExecStart=/usr/bin/redis-server --bind 127.0.0.1 --protected-mode yes --dir /var/lib/cad-admin-redis
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT

cat >/etc/systemd/system/cad-admin.service <<'UNIT'
[Unit]
Description=CAD Hermes admin API
Requires=cad-admin-mysql.service cad-admin-redis.service
After=cad-admin-mysql.service cad-admin-redis.service
[Service]
User=cad-admin
WorkingDirectory=/opt/cad-hermes-admin
Environment=CAD_DESKTOP_DOWNLOAD_ORIGIN=http://39.107.158.178
ExecStart=/usr/bin/java -Xms128m -Xmx384m -jar ruoyi-admin/target/ruoyi-admin.jar --spring.config.additional-location=file:/opt/cad-hermes-admin/application-prod.yml
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT

cat >/etc/nginx/conf.d/cad-hermes-admin.conf <<'NGINX'
server {
    listen 80;
    server_name 39.107.158.178;
    root /opt/cad-hermes-admin/ruoyi-ui/dist;
    client_max_body_size 1025m;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /prod-api/ {
        proxy_pass http://127.0.0.1:8080/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 900s;
    }

    location /profile/desktop-installers/ {
        proxy_pass http://127.0.0.1:8080;
    }
}
NGINX
chmod 0644 /etc/nginx/conf.d/cad-hermes-admin.conf

cat >/etc/systemd/system/cad-admin-nginx.service <<'UNIT'
[Unit]
Description=CAD Hermes HTTP frontend
After=network.target
[Service]
ExecStartPre=/usr/sbin/nginx -t
ExecStart=/usr/sbin/nginx -g "daemon off;"
ExecReload=/usr/sbin/nginx -s reload
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now cad-admin-mysql cad-admin-redis cad-admin cad-admin-nginx
