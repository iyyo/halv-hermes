CREATE TABLE IF NOT EXISTS cad_desktop_key (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NULL,
    label VARCHAR(100) NOT NULL,
    key_digest CHAR(64) NOT NULL UNIQUE,
    encrypted_key VARBINARY(128) NULL,
    expires_at DATETIME NULL,
    device_fingerprint CHAR(64) NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_key' AND column_name = 'encrypted_key'),
    'DO 0', 'ALTER TABLE cad_desktop_key ADD COLUMN encrypted_key VARBINARY(128) NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_key' AND column_name = 'user_id'),
    'DO 0', 'ALTER TABLE cad_desktop_key ADD COLUMN user_id BIGINT NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_key' AND column_name = 'expires_at'),
    'DO 0', 'ALTER TABLE cad_desktop_key ADD COLUMN expires_at DATETIME NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_key' AND column_name = 'device_fingerprint'),
    'DO 0', 'ALTER TABLE cad_desktop_key ADD COLUMN device_fingerprint CHAR(64) NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

CREATE TABLE IF NOT EXISTS cad_desktop_release (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    version VARCHAR(80) NOT NULL UNIQUE,
    installer_url VARCHAR(1500) NOT NULL,
    sha512 CHAR(88) NOT NULL,
    size_bytes BIGINT NOT NULL,
    published_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    author VARCHAR(64) NULL,
    offline_at TIMESTAMP NULL,
    is_online BOOLEAN NOT NULL DEFAULT TRUE
);

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_release' AND column_name = 'author'),
    'DO 0', 'ALTER TABLE cad_desktop_release ADD COLUMN author VARCHAR(64) NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_release' AND column_name = 'offline_at'),
    'DO 0', 'ALTER TABLE cad_desktop_release ADD COLUMN offline_at TIMESTAMP NULL');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

SET @cad_alter = IF(EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'cad_desktop_release' AND column_name = 'is_online'),
    'DO 0', 'ALTER TABLE cad_desktop_release ADD COLUMN is_online BOOLEAN NOT NULL DEFAULT TRUE');
PREPARE cad_stmt FROM @cad_alter;
EXECUTE cad_stmt;
DEALLOCATE PREPARE cad_stmt;

