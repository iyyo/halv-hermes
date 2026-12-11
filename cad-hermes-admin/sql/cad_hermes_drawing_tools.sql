-- Provision through the database migration role. The application only reads this table.
-- Version 1 was deployment-dependent and must never be backfilled.
CREATE TABLE IF NOT EXISTS cad_drawing_tool_version (
    tool_id BIGINT NOT NULL,
    tool_version INT NOT NULL CHECK (tool_version > 1),
    endpoint VARCHAR(2048) NOT NULL,
    credential_ref VARCHAR(128),
    PRIMARY KEY (tool_id, tool_version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_profile_tool (
    profile_id VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
    profile_revision INT NOT NULL,
    tool_id BIGINT NOT NULL,
    tool_version INT NOT NULL,
    PRIMARY KEY (profile_id, profile_revision, tool_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_tool_invocation (
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    invocation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    tool_id BIGINT NOT NULL,
    tool_version INT NOT NULL,
    argument_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state VARCHAR(16) NOT NULL,
    result_json TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (job_id, invocation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_tool_revocation (
    tool_id BIGINT NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cad_drawing_tool_reconciliation (
    job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    invocation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    dispatch_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    operator_id BIGINT,
    evidence VARCHAR(128),
    conclusion VARCHAR(32),
    reconciled_at TIMESTAMP NULL,
    PRIMARY KEY (job_id, invocation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
