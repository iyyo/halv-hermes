-- wwj. 气泡和实测表就绪后执行。每次创建冻结一份检验草稿及对应气泡排布。
-- 图版归档的附表，归属和访问范围由同一 job_id 的 cad_desktop_drawing_archive 决定。
CREATE TABLE IF NOT EXISTS cad_drawing_inspection_archive (
    job_id CHAR(36) NOT NULL PRIMARY KEY,
    manifest_json MEDIUMTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- 改版可先于父版到达，查询修复候选时再核对两版归属及图纸族。
CREATE TABLE IF NOT EXISTS cad_drawing_revision (
    job_id CHAR(36) NOT NULL PRIMARY KEY,
    parent_id CHAR(36) NOT NULL,
    INDEX revision_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS cad_drawing_report (
    event_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) NOT NULL,
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    device_fingerprint CHAR(64) NOT NULL,
    job_id CHAR(36) NOT NULL,
    operation_name VARCHAR(64) NOT NULL,
    mode VARCHAR(5) NOT NULL,
    revision BIGINT NOT NULL,
    batch_no VARCHAR(64) NOT NULL,
    piece_no VARCHAR(64) NOT NULL,
    request_id CHAR(36) NOT NULL,
    points_hash CHAR(64) NOT NULL,
    point_count INT NOT NULL,
    measured_count INT NOT NULL,
    recorded_ms BIGINT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    plan_json MEDIUMTEXT NOT NULL,
    xlsx LONGBLOB NOT NULL,
    UNIQUE KEY report_id (id),
    UNIQUE KEY report_request (tenant_id, user_id, request_id),
    INDEX report_history (tenant_id, user_id, device_fingerprint, job_id, operation_name, mode, event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
