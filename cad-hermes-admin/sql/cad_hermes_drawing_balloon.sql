-- wwj. 依赖桌面图版归档和企业成员表。每次保存追加一版检验气泡草稿，工序名称精确匹配。
CREATE TABLE IF NOT EXISTS cad_drawing_balloon (
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    device_fingerprint CHAR(64) NOT NULL,
    job_id CHAR(36) NOT NULL,
    operation_name VARCHAR(64) NOT NULL,
    mode VARCHAR(5) NOT NULL,
    revision BIGINT NOT NULL,
    request_id CHAR(36) NOT NULL,
    rows_json MEDIUMTEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (tenant_id, user_id, request_id),
    UNIQUE KEY balloon_revision (tenant_id, user_id, device_fingerprint, job_id, operation_name, mode, revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
