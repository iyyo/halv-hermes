-- wwj. One active enterprise per desktop account. Provision the mapping from verified enterprise membership.
-- When an account changes enterprise, reset valid_from. Historical archives require explicit ownership review.
CREATE TABLE IF NOT EXISTS cad_feedback_member (
    user_id BIGINT PRIMARY KEY,
    tenant_id BIGINT NOT NULL,
    can_manage BOOLEAN NOT NULL DEFAULT FALSE,
    valid_from DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX feedback_tenant (tenant_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_feedback (
    id CHAR(36) NOT NULL PRIMARY KEY,
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    request_id CHAR(36) NOT NULL,
    drawing_id CHAR(36) NOT NULL,
    category VARCHAR(32) NOT NULL,
    feature_id VARCHAR(128),
    description VARCHAR(2000) NOT NULL,
    region_json TEXT NULL,
    expected VARCHAR(500) NULL,
    rating VARCHAR(8) NULL,
    attachment_name VARCHAR(100) NULL,
    attachment_mime VARCHAR(10) NULL,
    attachment_data MEDIUMBLOB NULL,
    state VARCHAR(20) NOT NULL,
    revision INT NOT NULL DEFAULT 1,
    assignee BIGINT,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY feedback_request (tenant_id, user_id, request_id),
    INDEX feedback_queue (tenant_id, state, created_at),
    INDEX feedback_drawing (tenant_id, user_id, drawing_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_rating_event (
    event_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    device_fingerprint CHAR(64) NOT NULL,
    drawing_id CHAR(36) NOT NULL,
    request_id CHAR(36) NOT NULL,
    rating VARCHAR(8) NOT NULL,
    ticket_id CHAR(36) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY rating_request (tenant_id, user_id, request_id),
    INDEX rating_latest (tenant_id, user_id, drawing_id, device_fingerprint, event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_feedback_event (
    ticket_id CHAR(36) NOT NULL,
    revision INT NOT NULL,
    tenant_id BIGINT NOT NULL,
    actor_id BIGINT NOT NULL,
    request_id CHAR(36) NOT NULL,
    action VARCHAR(24) NOT NULL,
    note VARCHAR(2000) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (ticket_id, revision),
    UNIQUE KEY feedback_action (ticket_id, actor_id, request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 仅带修复版的 SUBMIT 生成快照。保留提交时的归档时间与差异，退回或重开后仍按事件读取。
CREATE TABLE IF NOT EXISTS cad_feedback_repair (
    ticket_id CHAR(36) NOT NULL,
    revision INT NOT NULL,
    tenant_id BIGINT NOT NULL,
    repair_job_id CHAR(36) NOT NULL,
    job_created_at DATETIME(3) NOT NULL,
    changes_json MEDIUMTEXT NOT NULL,
    regression VARCHAR(1000) NOT NULL,
    PRIMARY KEY (ticket_id, revision),
    FOREIGN KEY (ticket_id, revision) REFERENCES cad_feedback_event (ticket_id, revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
