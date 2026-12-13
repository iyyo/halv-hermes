-- Deploy before the model image-input capability update.
ALTER TABLE cad_desktop_model
    ADD COLUMN supports_images BOOLEAN NOT NULL DEFAULT FALSE;
