package com.ruoyi.web.controller.cad;

import java.net.URI;
import java.util.List;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.core.env.Environment;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;

/** Manages the model directory and publishes enabled entries to activated desktops. */
@RestController
public class DesktopModelController
{
    private final JdbcTemplate jdbc;
    private final DesktopKeys keys;
    private final DesktopKeyEncryption encryption;
    private final Environment environment;

    public DesktopModelController(JdbcTemplate jdbc, DesktopKeys keys, DesktopKeyEncryption encryption, Environment environment)
    {
        this.jdbc = jdbc;
        this.keys = keys;
        this.encryption = encryption;
        this.environment = environment;
    }

    public record ModelInput(@NotBlank @Pattern(regexp = "[A-Za-z0-9][A-Za-z0-9._/-]{0,119}") String modelKey,
        @NotBlank @Size(max = 120) String displayName, @NotBlank @Size(max = 200) String upstreamModel,
        @NotNull Boolean enabled, @Size(max = 2048) String upstreamUrl,
        @Pattern(regexp = "[!-~]{0,2048}") String upstreamApiKey, Boolean supportsImages) { }

    public record ManagedModel(long id, String modelKey, String displayName, String upstreamModel, boolean enabled,
        String upstreamUrl, boolean hasUpstreamApiKey, boolean supportsImages) { }

    public record DesktopModel(String modelKey, String displayName, boolean supportsImages, String protocol) { }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/models")
    public AjaxResult list()
    {
        return AjaxResult.success(jdbc.query(
            "select id, model_key, display_name, upstream_model, enabled, upstream_url, upstream_key is not null as has_key, supports_images from cad_desktop_model order by id",
            (row, index) -> new ManagedModel(row.getLong("id"), row.getString("model_key"),
                row.getString("display_name"), row.getString("upstream_model"), row.getBoolean("enabled"),
                row.getString("upstream_url"), row.getBoolean("has_key"), row.getBoolean("supports_images"))));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PostMapping("/cad/manage/models")
    public AjaxResult create(@Valid @RequestBody ModelInput model)
    {
        try
        {
            String url = upstreamUrl(model.upstreamUrl());
            if (!canEnable(model, url)) return AjaxResult.error("启用前请配置上游地址和 API 密钥");
            byte[] secret = upstreamKey(model, url);
            if (url != null && secret == null)
            {
                return AjaxResult.error("请填写上游 API 密钥");
            }
            jdbc.update("insert into cad_desktop_model(model_key, display_name, upstream_model, enabled, upstream_url, upstream_key, supports_images) values (?, ?, ?, ?, ?, ?, ?)",
                model.modelKey(), model.displayName().strip(), model.upstreamModel().strip(), model.enabled(), url, secret,
                Boolean.TRUE.equals(model.supportsImages()));
            return AjaxResult.success();
        }
        catch (DuplicateKeyException exception)
        {
            return AjaxResult.error("模型标识已存在");
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error("请填写有效的上游 HTTPS 地址及密钥");
        }
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PutMapping("/cad/manage/models/{id}")
    public AjaxResult update(@PathVariable long id, @Valid @RequestBody ModelInput model)
    {
        try
        {
            String url = upstreamUrl(model.upstreamUrl());
            if (!canEnable(model, url)) return AjaxResult.error("启用前请配置上游地址和 API 密钥");
            byte[] secret = upstreamKey(model, url);
            int updated = jdbc.update(
                """
                update cad_desktop_model set model_key = ?, display_name = ?, upstream_model = ?, enabled = ?, supports_images = ?,
                    upstream_key = case when ? is null then null else coalesce(?, upstream_key) end, upstream_url = ?
                where id = ? and (? is null or ? is not null or (upstream_url = ? and upstream_key is not null))
                """,
                model.modelKey(), model.displayName().strip(), model.upstreamModel().strip(), model.enabled(),
                Boolean.TRUE.equals(model.supportsImages()), url, secret, url, id, url, secret, url);
            return updated == 1 ? AjaxResult.success() : AjaxResult.error("模型不存在，或需要重新填写上游 API 密钥");
        }
        catch (DuplicateKeyException exception)
        {
            return AjaxResult.error("模型标识已存在");
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error("请填写有效的上游 HTTPS 地址及密钥");
        }
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PostMapping("/cad/manage/models/{id}/copy")
    public AjaxResult copy(@PathVariable long id, @Valid @RequestBody ModelInput model)
    {
        try
        {
            String url = upstreamUrl(model.upstreamUrl());
            if (!canEnable(model, url)) return AjaxResult.error("启用前请配置上游地址和 API 密钥");
            byte[] secret = upstreamKey(model, url);
            int inserted = jdbc.update("""
                insert into cad_desktop_model(model_key, display_name, upstream_model, enabled, supports_images, upstream_url, upstream_key)
                select ?, ?, ?, ?, ?, ?, case when ? is null then null else coalesce(?, upstream_key) end
                from cad_desktop_model where id = ?
                and (? is null or ? is not null or (upstream_url = ? and upstream_key is not null))
                """, model.modelKey(), model.displayName().strip(), model.upstreamModel().strip(), model.enabled(),
                Boolean.TRUE.equals(model.supportsImages()), url, url, secret, id, url, secret, url);
            return inserted == 1 ? AjaxResult.success() : AjaxResult.error("来源模型不存在，或需要重新填写上游 API 密钥");
        }
        catch (DuplicateKeyException exception)
        {
            return AjaxResult.error("模型标识已存在");
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error("请填写有效的上游 HTTPS 地址及密钥");
        }
    }

    private boolean canEnable(ModelInput model, String url)
    {
        return !model.enabled() || url != null || (upstreamUrl(environment.getProperty("cad.desktop.inference-url")) != null
            && !environment.getProperty("cad.desktop.inference-api-key", "").isBlank());
    }

    static String upstreamUrl(String value)
    {
        if (value == null || value.isBlank())
        {
            return null;
        }
        URI uri = URI.create(value.strip());
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
            || uri.getUserInfo() != null || uri.getFragment() != null || uri.getQuery() != null)
        {
            throw new IllegalArgumentException("Invalid model endpoint");
        }
        String normalized = uri.toASCIIString();
        if (normalized.length() > 2048) throw new IllegalArgumentException("Model endpoint is too long");
        return normalized;
    }

    static boolean responsesEndpoint(String url)
    {
        return url != null && URI.create(url).getPath().replaceFirst("/+$", "").endsWith("/responses");
    }

    private byte[] upstreamKey(ModelInput model, String url)
    {
        if (model.upstreamApiKey() == null || model.upstreamApiKey().isEmpty())
        {
            return null;
        }
        if (url == null)
        {
            throw new IllegalArgumentException("Missing model endpoint");
        }
        return encryption.encrypt(model.upstreamApiKey(), "model:" + url);
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @DeleteMapping("/cad/manage/models/{id}")
    public AjaxResult delete(@PathVariable long id)
    {
        return jdbc.update("delete from cad_desktop_model where id = ?", id) == 1
            ? AjaxResult.success() : AjaxResult.error("模型不存在");
    }

    @Anonymous
    @GetMapping("/cad/desktop/models")
    public ResponseEntity<AjaxResult> desktopModels(
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        if (!keys.accepts(key, device))
        {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).cacheControl(CacheControl.noStore())
                .body(AjaxResult.error(403, "桌面授权无效"));
        }
        List<DesktopModel> models = jdbc.query(
            "select model_key, display_name, supports_images, upstream_url from cad_desktop_model where enabled = true order by id",
            (row, index) -> new DesktopModel(row.getString("model_key"), row.getString("display_name"),
                row.getBoolean("supports_images"), responsesEndpoint(row.getString("upstream_url")) ? "responses" : "chat"));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(AjaxResult.success(models));
    }
}
