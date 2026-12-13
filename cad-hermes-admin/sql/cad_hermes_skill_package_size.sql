-- Existing deployments must apply this migration before importing larger skill packages.
ALTER TABLE cad_skill_package
    MODIFY artifact longblob NOT NULL,
    MODIFY original_zip longblob NOT NULL;

-- Allow the original ZIP and converted artifact in one INSERT. Requires database administrator privileges.
SET GLOBAL max_allowed_packet = 268435456;
