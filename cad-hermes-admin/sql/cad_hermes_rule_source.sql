-- @author wwj  企业资料及导入、解析重试回执。成员关系使用 cad_feedback_member。
CREATE TABLE IF NOT EXISTS cad_rule_source (
    event_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    id CHAR(36) NOT NULL,
    tenant_id BIGINT NOT NULL,
    author_id BIGINT NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    series VARCHAR(64) NOT NULL,
    edition VARCHAR(64) NOT NULL,
    source_status VARCHAR(16) NOT NULL,
    source_location VARCHAR(512) NOT NULL,
    sha256 CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    preview VARCHAR(2048),
    original_data MEDIUMBLOB NOT NULL,
    UNIQUE KEY rule_source_id (id),
    UNIQUE KEY rule_source_digest (tenant_id, sha256),
    INDEX rule_source_history (tenant_id, event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS cad_rule_source_request (
    tenant_id BIGINT NOT NULL,
    actor_id BIGINT NOT NULL,
    request_id CHAR(36) NOT NULL,
    source_id CHAR(36) NOT NULL,
    request_action VARCHAR(16) NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (tenant_id, actor_id, request_id),
    INDEX rule_source_requests (tenant_id, source_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
