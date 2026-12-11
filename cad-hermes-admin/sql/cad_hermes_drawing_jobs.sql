CREATE TABLE IF NOT EXISTS cad_drawing_job (
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    device_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    profile_revision INT NOT NULL,
    model_id BIGINT NOT NULL,
    upstream_model VARCHAR(200) NOT NULL,
    upstream_url VARCHAR(2048),
    upstream_key BLOB,
    skill_id VARCHAR(64) NOT NULL,
    skill_version VARCHAR(32) NOT NULL,
    protocol_version INT NOT NULL,
    PRIMARY KEY (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
