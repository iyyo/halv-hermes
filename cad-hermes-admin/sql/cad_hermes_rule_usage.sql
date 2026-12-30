-- wwj. 与桌面图版同事务存档。无命中时保留显式选择的范围及实际输入，version 为 0。
CREATE TABLE IF NOT EXISTS cad_rule_usage (
    job_id CHAR(36) NOT NULL PRIMARY KEY,
    tenant_id BIGINT NOT NULL,
    series VARCHAR(64) NOT NULL,
    operation_name VARCHAR(64) NOT NULL,
    end_side VARCHAR(5) NOT NULL,
    release_id CHAR(36) NULL,
    version INT NOT NULL DEFAULT 0,
    side DECIMAL(8,3) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX rule_scope_usage (tenant_id, series, operation_name, end_side, created_at),
    INDEX rule_release_usage (tenant_id, release_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
