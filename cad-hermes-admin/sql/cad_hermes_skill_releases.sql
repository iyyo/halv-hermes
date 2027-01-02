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

CREATE TABLE IF NOT EXISTS cad_skill_publication_history (
    skill_id varchar(64) NOT NULL,
    version varchar(32) NOT NULL,
    published_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (skill_id, version),
    FOREIGN KEY (skill_id, version) REFERENCES cad_skill_package(skill_id, version)
);

CREATE TABLE IF NOT EXISTS cad_skill_withdrawal (
    skill_id varchar(64) NOT NULL,
    version varchar(32) NOT NULL,
    PRIMARY KEY (skill_id, version),
    FOREIGN KEY (skill_id, version) REFERENCES cad_skill_package(skill_id, version)
);

INSERT IGNORE INTO cad_skill_publication_history (skill_id, version)
SELECT skill_id, version FROM cad_skill_publication;

CREATE TABLE IF NOT EXISTS cad_skill_group (
    group_id varchar(64) PRIMARY KEY,
    latest_revision int NOT NULL,
    published_revision int NULL
);

CREATE TABLE IF NOT EXISTS cad_skill_group_revision (
    group_id varchar(64) NOT NULL,
    revision int NOT NULL,
    definition text NOT NULL,
    created_by varchar(64) NOT NULL,
    created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, revision),
    FOREIGN KEY (group_id) REFERENCES cad_skill_group(group_id)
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

CREATE TABLE IF NOT EXISTS cad_skill_route_usage (
    event_id char(36) PRIMARY KEY,
    group_id varchar(64) NOT NULL,
    group_revision int NOT NULL,
    catalog_revision varchar(96) NOT NULL,
    skill_id varchar(64) NOT NULL,
    version varchar(32) NOT NULL,
    user_id bigint NOT NULL,
    device_fingerprint char(64) NOT NULL,
    used_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_skill_route_usage_group (group_id, group_revision, used_at),
    INDEX idx_skill_route_usage_skill (skill_id, version, used_at)
);
