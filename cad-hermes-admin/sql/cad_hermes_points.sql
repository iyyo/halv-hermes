CREATE TABLE IF NOT EXISTS cad_points_ledger (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    kind VARCHAR(20) NOT NULL,
    delta INT NOT NULL,
    checkin_date DATE DEFAULT NULL,
    streak INT DEFAULT NULL,
    description VARCHAR(200) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY cad_points_daily (user_id, checkin_date),
    INDEX cad_points_history (user_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
