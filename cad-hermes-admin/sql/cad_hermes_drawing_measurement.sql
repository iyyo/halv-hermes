-- wwj. 同一图版按工序、批次、件号、特性和测点追加原始实测，复测保留前一条记录。
-- recorded_ms 为测量记录写入时的 UTC 毫秒，created_at 与企业成员生效时间使用同一数据库时钟。
CREATE TABLE IF NOT EXISTS cad_drawing_measurement (
    event_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) NOT NULL,
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    device_fingerprint CHAR(64) NOT NULL,
    job_id CHAR(36) NOT NULL,
    request_id CHAR(36) NOT NULL,
    previous_id CHAR(36) NULL,
    target_hash CHAR(64) NOT NULL,
    item_id VARCHAR(512) NOT NULL,
    position_id VARCHAR(512) NOT NULL,
    operation_name VARCHAR(64) NOT NULL,
    batch_no VARCHAR(64) NOT NULL,
    piece_no VARCHAR(64) NOT NULL,
    input_json TEXT NOT NULL,
    design_json TEXT NOT NULL,
    reason VARCHAR(24) NOT NULL,
    recorded_ms BIGINT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY measurement_id (id),
    UNIQUE KEY measurement_request (tenant_id, user_id, request_id),
    INDEX measurement_history (tenant_id, user_id, device_fingerprint, job_id, target_hash, event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
