package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.util.Map;

import com.alibaba.fastjson2.JSON;
import com.alibaba.fastjson2.JSONException;
import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import com.ruoyi.common.utils.SecurityUtils;

/** @author wwj */
@RestController
public class SkillPackageController
{
    private final SkillPackages packages;
    private final SkillGroups groups;
    private final DesktopKeys keys;

    public SkillPackageController(SkillPackages packages, SkillGroups groups, DesktopKeys keys)
    {
        this.packages = packages;
        this.groups = groups;
        this.keys = keys;
    }

    @GetMapping("/cad/manage/skill-groups")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult skillGroups()
    {
        return AjaxResult.success(groups.list());
    }

    @GetMapping("/cad/manage/skill-groups/{id}/revisions/{revision}")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult skillGroupRevision(@PathVariable String id, @PathVariable int revision)
    {
        var definition = groups.load(id, revision);
        return definition == null ? AjaxResult.error("技能组版本不存在") : AjaxResult.success(definition);
    }

    @PutMapping("/cad/manage/skill-groups/{id}")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult saveSkillGroup(@PathVariable String id, @RequestBody SkillGroups.Definition body)
    {
        try { return AjaxResult.success(groups.save(id, body, SecurityUtils.getUsername())); }
        catch (IllegalArgumentException exception) { return AjaxResult.error(exception.getMessage()); }
    }

    @PostMapping("/cad/manage/skill-groups/{id}/revisions/{revision}/publish")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult publishSkillGroup(@PathVariable String id, @PathVariable int revision)
    {
        try { return groups.publish(id, revision) ? AjaxResult.success() : AjaxResult.error("技能组版本不存在"); }
        catch (IllegalArgumentException exception) { return AjaxResult.error(exception.getMessage()); }
    }

    @PostMapping("/cad/manage/skill-groups/{id}/withdraw")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult withdrawSkillGroup(@PathVariable String id)
    {
        return groups.withdraw(id) ? AjaxResult.success() : AjaxResult.error("技能组尚未发布");
    }

    @PostMapping("/cad/manage/skill-groups/{id}/revisions/{revision}/rollback")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult rollbackSkillGroup(@PathVariable String id, @PathVariable int revision)
    {
        try
        {
            return groups.publish(id, revision) ? AjaxResult.success(revision) : AjaxResult.error("技能组版本不存在");
        }
        catch (IllegalArgumentException exception) { return AjaxResult.error(exception.getMessage()); }
    }

    @GetMapping("/cad/manage/skill-packages")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult list()
    {
        return AjaxResult.success(packages.list(false));
    }

    @PostMapping("/cad/manage/skill-packages/preview")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult preview(@RequestParam MultipartFile zip)
    {
        try
        {
            var archive = SkillZip.read(read(zip));
            var scripts = archive.files().keySet().stream().filter(SkillZip::isExecutable).toList();
            return AjaxResult.success(Map.of("candidates", archive.candidates(), "scripts", scripts,
                "hostTools", packages.hostTools()));
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error(exception.getMessage());
        }
        catch (IOException exception)
        {
            return AjaxResult.error("无法读取 ZIP 或技能说明");
        }
    }

    @PostMapping("/cad/manage/skill-packages")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult upload(@RequestParam MultipartFile zip, @RequestParam String selections)
    {
        try
        {
            packages.importZip(read(zip), JSON.parseArray(selections, SkillPackages.Selection.class));
            return AjaxResult.success();
        }
        catch (DuplicateKeyException exception)
        {
            return AjaxResult.error("所选技能版本已存在");
        }
        catch (IllegalArgumentException exception)
        {
            return AjaxResult.error(exception.getMessage());
        }
        catch (IOException | JSONException exception)
        {
            return AjaxResult.error("无法读取 ZIP 或技能配置");
        }
    }

    public record DisplayName(String name) { }

    @PutMapping("/cad/manage/skill-packages/{id}/{version}/display-name")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult displayName(@PathVariable String id, @PathVariable String version, @RequestBody DisplayName body)
    {
        String name = body.name() == null ? "" : body.name().strip();
        if (name.length() > 120 || !hasChinese(name))
            return AjaxResult.error("请输入包含中文的展示名称，最多 120 字");
        return packages.rename(id, version, name) ? AjaxResult.success() : AjaxResult.error("技能版本不存在");
    }

    private static boolean hasChinese(String name)
    {
        return name.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN);
    }

    @PutMapping("/cad/manage/skill-packages/{id}/{version}/availability")
    @PreAuthorize("@ss.hasRole('admin')")
    public AjaxResult availability(@PathVariable String id, @PathVariable String version, @RequestBody Map<String, Boolean> body)
    {
        Boolean online = body.get("online");
        return online != null && packages.availability(id, version, online)
            ? AjaxResult.success() : AjaxResult.error("技能版本不存在或已下架");
    }

    @Anonymous
    @GetMapping("/cad/desktop/skill-packages")
    public ResponseEntity<?> catalog(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return keys.accepts(key, device) ? ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(packages.list(true))
            : ResponseEntity.status(401).build();
    }

    @Anonymous
    @GetMapping("/cad/desktop/skill-catalog")
    public ResponseEntity<?> skillCatalog(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        return keys.accepts(key, device) ? ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(groups.catalog())
            : ResponseEntity.status(401).build();
    }

    @Anonymous
    @GetMapping("/cad/desktop/skill-packages/{id}/{version}")
    public ResponseEntity<byte[]> download(@PathVariable String id, @PathVariable String version,
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device)
    {
        if (!keys.accepts(key, device)) return ResponseEntity.status(401).build();
        byte[] artifact = packages.download(id, version);
        if (artifact == null && groups.packageInPublishedCatalog(id, version))
            artifact = packages.downloadCatalogPackage(id, version);
        return artifact == null ? ResponseEntity.notFound().build()
            : ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.parseMediaType("application/zip")).body(artifact);
    }

    private static byte[] read(MultipartFile zip) throws IOException
    {
        if (zip.isEmpty() || zip.getSize() > SkillZip.MAX_UPLOAD)
            throw new IllegalArgumentException("请选择不超过 64 MiB 的 ZIP");
        try (var input = zip.getInputStream())
        {
            return input.readNBytes(SkillZip.MAX_UPLOAD + 1);
        }
    }
}
