CREATE TABLE IF NOT EXISTS cad_desktop_model (
    id BIGINT NOT NULL AUTO_INCREMENT,
    model_key VARCHAR(120) COLLATE utf8mb4_bin NOT NULL,
    display_name VARCHAR(120) NOT NULL,
    upstream_model VARCHAR(200) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (id),
    UNIQUE KEY uk_cad_desktop_model_key (model_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
