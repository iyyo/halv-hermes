CREATE TABLE IF NOT EXISTS cad_desktop_chat_log (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    model VARCHAR(200) NOT NULL,
    job_id CHAR(36),
    question MEDIUMTEXT NOT NULL,
    answer MEDIUMTEXT NOT NULL,
    status VARCHAR(20) NOT NULL,
    duration_ms BIGINT NOT NULL,
    created_at DATETIME(3) NOT NULL,
    INDEX chat_created (created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_desktop_drawing_archive (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    device_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(255) NOT NULL,
    dwg MEDIUMBLOB NOT NULL,
    pdf MEDIUMBLOB,
    geometry JSON,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX drawing_created (created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
