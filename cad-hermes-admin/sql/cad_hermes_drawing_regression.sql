-- wwj。先执行图纸反馈和检验清单归档脚本。入集只保存审核时的脱敏投影。
-- 当前修订与通过修订不一致即停用，重开、重新修复均需再次审核。
CREATE TABLE IF NOT EXISTS cad_feedback_regression (
    tenant_id BIGINT NOT NULL,
    ticket_id CHAR(36) NOT NULL,
    accepted_revision INT NOT NULL,
    submitted_revision INT NOT NULL,
    approved_by BIGINT NOT NULL,
    digest CHAR(64) NOT NULL,
    sample_json MEDIUMTEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (tenant_id, ticket_id, accepted_revision),
    INDEX regression_history (tenant_id, created_at, ticket_id, accepted_revision),
    FOREIGN KEY (ticket_id, accepted_revision) REFERENCES cad_feedback_event (ticket_id, revision),
    FOREIGN KEY (ticket_id, submitted_revision) REFERENCES cad_feedback_repair (ticket_id, revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
