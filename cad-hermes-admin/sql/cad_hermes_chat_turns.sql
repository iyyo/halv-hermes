CREATE TABLE IF NOT EXISTS cad_desktop_chat_turn (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    turn_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id BIGINT NOT NULL,
    model VARCHAR(200) NOT NULL,
    question MEDIUMTEXT NOT NULL,
    answer MEDIUMTEXT NOT NULL,
    status VARCHAR(20) NOT NULL,
    duration_ms BIGINT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY chat_turn_identity (user_id, turn_key),
    INDEX chat_turn_created (created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
