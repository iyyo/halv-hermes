CREATE TABLE IF NOT EXISTS cad_drawing_profile_version (
    profile_id VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    revision INT NOT NULL,
    default_model_id BIGINT NOT NULL,
    skill_id VARCHAR(64) NOT NULL,
    skill_version VARCHAR(32) NOT NULL,
    min_client_version VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (profile_id, revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
