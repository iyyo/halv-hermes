CREATE TABLE IF NOT EXISTS cad_skill_release (
    version varchar(32) PRIMARY KEY,
    source varchar(16) NOT NULL,
    sha256 char(64) NOT NULL,
    artifact mediumblob NOT NULL,
    online boolean NOT NULL DEFAULT false,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cad_skill_sync_run (
    id bigint AUTO_INCREMENT PRIMARY KEY,
    trigger_type varchar(16) NOT NULL,
    result varchar(16) NOT NULL,
    version varchar(32),
    checked_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cad_skill_package (
    skill_id varchar(64) NOT NULL,
    version varchar(32) NOT NULL,
    manifest text NOT NULL,
    sha256 char(64) NOT NULL,
    artifact longblob NOT NULL,
    original_zip longblob NOT NULL,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (skill_id, version)
);

CREATE TABLE IF NOT EXISTS cad_skill_publication (
    skill_id varchar(64) PRIMARY KEY,
    version varchar(32) NOT NULL,
    FOREIGN KEY (skill_id, version) REFERENCES cad_skill_package(skill_id, version)
);

CREATE TABLE IF NOT EXISTS cad_skill_usage (
    event_id char(36) PRIMARY KEY,
    skill_id varchar(64) NOT NULL,
    version varchar(32) NOT NULL,
    user_id bigint NOT NULL,
    device_fingerprint char(64) NOT NULL,
    used_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_skill_usage_version (skill_id, version, used_at)
);
