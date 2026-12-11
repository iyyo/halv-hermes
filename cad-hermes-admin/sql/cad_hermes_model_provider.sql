ALTER TABLE cad_desktop_model
    ADD COLUMN upstream_url VARCHAR(2048) COLLATE utf8mb4_bin NULL,
    ADD COLUMN upstream_key VARBINARY(2080) NULL;
