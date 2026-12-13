package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.util.Map;

import org.springframework.http.HttpHeaders;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;

/** @author wwj */
@RestController
public class SkillReleaseController
{
    private final SkillReleases releases;
    private final DesktopKeys keys;

    public SkillReleaseController(SkillReleases releases, DesktopKeys keys)
    {
        this.releases = releases;
        this.keys = keys;
    }

    @GetMapping("/cad/manage/skill-releases")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult list()
    {
        return AjaxResult.success(releases.list(false));
    }

    @GetMapping("/cad/manage/skill-releases/sync-summary")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult syncSummary()
    {
        return AjaxResult.success(releases.latestSync());
    }

    @PostMapping(value = "/cad/manage/skill-releases", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult upload(@RequestParam String version, @RequestParam MultipartFile wheel) throws IOException
    {
        try (var content = wheel.getInputStream())
        {
            return releases.upload(version, wheel.getOriginalFilename(), content)
                ? AjaxResult.success() : AjaxResult.error("该版本已存在");
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error(exception.getMessage());
        }
    }

    @PutMapping("/cad/manage/skill-releases/{version}/availability")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult availability(@PathVariable String version, @RequestBody Map<String, Boolean> body)
    {
        Boolean online = body.get("online");
        return online != null && releases.setOnline(version, online)
            ? AjaxResult.success() : AjaxResult.error("版本不存在或状态无效");
    }

    @Anonymous
    @GetMapping("/cad/desktop/skill-releases")
    public ResponseEntity<?> available(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return keys.accepts(key, device) ? ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(releases.list(true))
            : ResponseEntity.status(401).build();
    }

    @Anonymous
    @GetMapping("/cad/desktop/skill-releases/{version}/wheel")
    public ResponseEntity<byte[]> download(@PathVariable String version,
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        if (!keys.accepts(key, device)) return ResponseEntity.status(401).build();
        return releases.artifact(version).map(bytes -> ResponseEntity.ok()
            .cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=" + SkillReleases.filename(version))
            .contentType(MediaType.APPLICATION_OCTET_STREAM).body(bytes))
            .orElseGet(() -> ResponseEntity.notFound().build());
    }
}
