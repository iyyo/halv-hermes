package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.net.URI;
import java.util.List;
import java.util.regex.Pattern;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.annotation.Log;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.enums.BusinessType;
import com.ruoyi.common.utils.SecurityUtils;

/** 管理供用户手动下载的 Windows 安装包。 @author wwj */
@RestController
public class DesktopReleaseController
{
    private static final Pattern VERSION = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,63}");
    private static final Pattern SHA512 = Pattern.compile("[A-Za-z0-9+/]{86}==");
    private final JdbcTemplate jdbc;
    private final DesktopInstallerStorage installers;

    public DesktopReleaseController(JdbcTemplate jdbc, DesktopKeys keys, DesktopInstallerStorage installers)
    {
        this.jdbc = jdbc;
        this.installers = installers;
    }

    public record Release(String version, String installerUrl, String sha512, long sizeBytes) { }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/releases")
    public AjaxResult list()
    {
        return AjaxResult.success(jdbc.queryForList("select version, installer_url as installerUrl, "
            + "size_bytes as sizeBytes, author, published_at as publishedAt, offline_at as offlineAt, "
            + "is_online as online from cad_desktop_release order by id desc"));
    }

    public record Availability(@NotNull Boolean online) { }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面版本", businessType = BusinessType.UPDATE)
    @PutMapping("/cad/manage/releases/{version}/availability")
    public AjaxResult availability(@PathVariable String version, @Valid @RequestBody Availability request)
    {
        String timestamp = request.online() ? "published_at" : "offline_at";
        int updated = jdbc.update("update cad_desktop_release set is_online = ?, " + timestamp
            + " = current_timestamp where version = ? and is_online <> ?", request.online(), version, request.online());
        return updated == 1 ? AjaxResult.success() : AjaxResult.error("版本不存在或状态已变更，请刷新列表");
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面版本", businessType = BusinessType.INSERT)
    @PostMapping(value = "/cad/manage/releases", consumes = MediaType.APPLICATION_JSON_VALUE)
    public AjaxResult publish(@RequestBody Release release)
    {
        if (release.version() == null || !VERSION.matcher(release.version()).matches()
            || release.sha512() == null || !SHA512.matcher(release.sha512()).matches()
            || release.sizeBytes() <= 0 || !validInstallerUrl(release.installerUrl()))
        {
            return AjaxResult.error("请填写版本号、安装包地址、SHA-512 和文件字节数");
        }
        return insert(release);
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "桌面版本", businessType = BusinessType.INSERT, isSaveRequestData = false)
    @PostMapping(value = "/cad/manage/releases", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public AjaxResult upload(@RequestParam String version, @RequestParam MultipartFile installer) throws IOException
    {
        if (!VERSION.matcher(version).matches())
        {
            return AjaxResult.error("版本号支持字母、数字、点、下划线和短横线，最多 64 字符");
        }
        if (Boolean.TRUE.equals(jdbc.queryForObject(
            "select exists(select 1 from cad_desktop_release where version = ?)", Boolean.class, version)))
        {
            return AjaxResult.error("该版本已发布，请使用新版本号");
        }
        DesktopInstallerStorage.StoredInstaller stored;
        try
        {
            stored = installers.store(version, installer);
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error(exception.getMessage());
        }
        boolean published = false;
        try
        {
            AjaxResult result = insert(stored.release());
            published = result.isSuccess();
            return result;
        }
        finally
        {
            if (!published) installers.discard(stored);
        }
    }

    private AjaxResult insert(Release release)
    {
        try
        {
            jdbc.update("insert into cad_desktop_release(version, installer_url, sha512, size_bytes, author) values (?, ?, ?, ?, ?)",
                release.version(), release.installerUrl(), release.sha512(), release.sizeBytes(), SecurityUtils.getUsername());
            return AjaxResult.success();
        }
        catch (DuplicateKeyException exception)
        {
            return AjaxResult.error("该版本已发布，请使用新版本号");
        }
    }

    @Anonymous
    @GetMapping("/profile/desktop-installers/{filename}")
    public ResponseEntity<Resource> download(@PathVariable String filename)
    {
        Resource installer = installers.find(filename);
        if (installer == null || !Boolean.TRUE.equals(jdbc.queryForObject(
            "select exists(select 1 from cad_desktop_release where is_online = true "
                + "and substring_index(installer_url, '/', -1) = ?)", Boolean.class, filename)))
        {
            return ResponseEntity.notFound().build();
        }
        // Spring MVC streams Resource responses and serves Range requests as partial content.
        return ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(filename).build().toString())
            .contentType(MediaType.APPLICATION_OCTET_STREAM)
            .body(installer);
    }

    @Anonymous
    @GetMapping(value = "/cad/desktop/updates/latest.yml", produces = "application/yaml")
    public ResponseEntity<?> latest(
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @Anonymous
    @GetMapping("/cad/downloads")
    public AjaxResult publicDownloads()
    {
        return AjaxResult.success(jdbc.queryForList("select version, installer_url as installerUrl, "
            + "size_bytes as sizeBytes from cad_desktop_release where is_online = true order by id desc"));
    }

    private static boolean validInstallerUrl(String value)
    {
        if (value == null || value.length() > 1500)
        {
            return false;
        }
        try
        {
            URI uri = URI.create(value);
            return List.of("http", "https").contains(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                && uri.getFragment() == null && uri.getPath().endsWith(".exe");
        }
        catch (IllegalArgumentException exception)
        {
            return false;
        }
    }
}
