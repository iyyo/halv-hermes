package com.ruoyi.web.controller.cad;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import com.alibaba.fastjson2.JSON;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** @author wwj */
@Service
public class SkillPackages
{
    private final JdbcTemplate jdbc;
    private static final String VERSION_CORE = "(0|[1-9][0-9]{0,7})(\\.(0|[1-9][0-9]{0,7})){2}";
    private static final String PRERELEASE_ID = "(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
    private static final String VERSION = VERSION_CORE + "(-" + PRERELEASE_ID + "(\\." + PRERELEASE_ID + ")*)?";
    static final java.util.Map<String, String> HOST_TOOLS = java.util.Map.of(
            "halv_read_cad_pdf", "PDF 图纸识读", "halv_restore_cad_pdf", "PDF 矢量还原",
            "halv_cad_draft", "CAD 图纸", "halv_maiyulao_cad", "图纸识读",
            "halv_parametric_modeling", "三维建模", "halv_prepare_cad_restore", "图纸还原准备");
    private java.util.Map<String, String> hostTools = HOST_TOOLS;

    @org.springframework.beans.factory.annotation.Value("#{${cad.skills.host-tools}}")
    public void setHostTools(java.util.Map<String, String> tools)
    {
        hostTools = java.util.Map.copyOf(tools);
    }

    public java.util.Map<String, String> hostTools()
    {
        return hostTools;
    }

    public SkillPackages(JdbcTemplate jdbc)
    {
        this.jdbc = jdbc;
    }

    public record Selection(String entry, String skillId, String version, String name, String minClientVersion,
        List<String> tools) { }

    public record Runtime(String kind, List<String> tools) { }

    public record Manifest(int schemaVersion, String skillId, String version, String name, String description,
        String minClientVersion, String entry, Runtime runtime) { }

    public record Release(Manifest manifest, String sha256, long sizeBytes, boolean online, LocalDateTime createdAt) { }

    @Transactional(rollbackFor = IOException.class)
    public void importZip(byte[] original, List<Selection> selections) throws IOException
    {
        var archive = SkillZip.read(original);
        if (selections == null || selections.isEmpty() || selections.size() > archive.candidates().size())
            throw new IllegalArgumentException("请选择要导入的技能");
        var entries = new HashSet<String>();
        var ids = new HashSet<String>();
        for (var selection : selections)
        {
            if (selection == null || !entries.add(selection.entry()) || !ids.add(selection.skillId()))
                throw new IllegalArgumentException("每次导入需使用不同的技能标识和入口");
            var candidate = archive.candidates().stream().filter(row -> row.entry().equals(selection.entry()))
                .findFirst().orElseThrow(() -> new IllegalArgumentException("所选技能入口不存在"));
            var manifest = manifest(selection, candidate);
            byte[] artifact = convert(archive, candidate, manifest);
            jdbc.update("insert into cad_skill_package(skill_id, version, manifest, sha256, artifact, original_zip) "
                + "values (?, ?, ?, ?, ?, ?)", manifest.skillId(), manifest.version(), JSON.toJSONString(manifest),
                sha256(artifact), artifact, original);
        }
    }

    private Manifest manifest(Selection selection, SkillZip.Candidate candidate)
    {
        if (selection.skillId() == null || !selection.skillId().matches("[a-z][a-z0-9-]{0,63}")
            || selection.version() == null || !selection.version().matches(VERSION_CORE)
            || selection.minClientVersion() == null || selection.minClientVersion().length() > 32
            || !selection.minClientVersion().matches(VERSION) || selection.name() == null
            || selection.name().isBlank() || selection.name().length() > 120)
            throw new IllegalArgumentException("请填写有效的技能标识、名称和版本");
        List<String> tools = selection.tools() == null ? List.of() : selection.tools();
        if (tools.stream().anyMatch(tool -> tool == null || !hostTools.containsKey(tool)))
            throw new IllegalArgumentException("技能引用了未注册的宿主工具");
        Runtime runtime = new Runtime(tools.isEmpty() ? "instructions" : "host-tool", tools.stream().distinct().toList());
        String name = candidate.displayName() == null ? selection.name().strip() : candidate.displayName();
        return new Manifest(1, selection.skillId(), selection.version(), name,
            candidate.description(), selection.minClientVersion(), "SKILL.md", runtime);
    }

    private static byte[] convert(SkillZip.Archive archive, SkillZip.Candidate candidate, Manifest manifest) throws IOException
    {
        var bytes = new ByteArrayOutputStream();
        String directory = candidate.entry().substring(0, candidate.entry().length() - "SKILL.md".length());
        try (var zip = new ZipOutputStream(bytes))
        {
            zip.putNextEntry(new ZipEntry("skill.json"));
            zip.write(JSON.toJSONBytes(manifest));
            zip.closeEntry();
            for (var file : archive.files().entrySet())
            {
                if (!file.getKey().startsWith(directory)) continue;
                String relative = file.getKey().substring(directory.length());
                if (relative.equalsIgnoreCase("skill.json") || SkillZip.isExecutable(relative)) continue;
                if (!relative.equals("SKILL.md") && !relative.matches("(?i).+\\.(md|txt|json|ya?ml|csv|svg|png|jpe?g|webp|pdf|dxf)$"))
                    continue;
                boolean belongsToAnotherSkill = archive.candidates().stream().anyMatch(other ->
                    !other.entry().equals(candidate.entry()) && other.entry().startsWith(directory)
                    && file.getKey().startsWith(other.entry().substring(0, other.entry().length() - "SKILL.md".length())));
                if (belongsToAnotherSkill) continue;
                zip.putNextEntry(new ZipEntry(relative));
                if (relative.equals("SKILL.md"))
                {
                    String markdown = new String(file.getValue(), StandardCharsets.UTF_8)
                        .replaceFirst("^\\uFEFF", "").replaceFirst("(?s)\\A---\\R.*?\\R---(?:\\R|$)", "");
                    String header = "---\nname: " + manifest.skillId() + "\ndescription: "
                        + JSON.toJSONString(manifest.description().isBlank() ? manifest.name() : manifest.description())
                        + "\ndisable-model-invocation: true\n---\n";
                    zip.write((header + markdown).getBytes(StandardCharsets.UTF_8));
                }
                else zip.write(file.getValue());
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }

    public List<Release> list(boolean onlineOnly)
    {
        return jdbc.query("""
            select p.manifest, p.sha256, octet_length(p.artifact) size_bytes, r.version is not null online, p.created_at
            from cad_skill_package p left join cad_skill_publication r on r.skill_id = p.skill_id and r.version = p.version
            """ + (onlineOnly ? " where r.version is not null" : "") + " order by p.skill_id, p.created_at desc",
            (row, index) -> new Release(JSON.parseObject(row.getString("manifest"), Manifest.class), row.getString("sha256"),
                row.getLong("size_bytes"), row.getBoolean("online"), row.getObject("created_at", LocalDateTime.class)));
    }

    public boolean rename(String id, String version, String name)
    {
        return jdbc.update("update cad_skill_package set manifest = json_set(manifest, '$.name', ?) where skill_id = ? and version = ?",
            name, id, version) > 0;
    }

    @Transactional
    public boolean availability(String id, String version, boolean online)
    {
        if (!online)
        {
            if (!wasPublished(id, version)) return false;
            jdbc.update("delete from cad_skill_publication where skill_id = ? and version = ?", id, version);
            return jdbc.update("insert ignore into cad_skill_withdrawal(skill_id, version) values (?, ?)", id, version) == 1;
        }
        boolean changed = jdbc.update("""
            insert into cad_skill_publication(skill_id, version)
            select skill_id, version from cad_skill_package where skill_id = ? and version = ?
            on duplicate key update version = ?
            """, id, version, version) > 0;
        if (changed)
        {
            jdbc.update("insert ignore into cad_skill_publication_history(skill_id, version) values (?, ?)", id, version);
            jdbc.update("delete from cad_skill_withdrawal where skill_id = ? and version = ?", id, version);
        }
        return changed;
    }

    public byte[] download(String id, String version)
    {
        return jdbc.query("""
            select p.artifact from cad_skill_package p join cad_skill_publication r
            on r.skill_id = p.skill_id and r.version = p.version where p.skill_id = ? and p.version = ?
            """, (row, index) -> row.getBytes(1), id, version).stream().findFirst().orElse(null);
    }

    public Release availableRelease(String id, String version)
    {
        return jdbc.query("select p.manifest, p.sha256, octet_length(p.artifact) size_bytes, "
                + "exists(select 1 from cad_skill_publication r where r.skill_id = p.skill_id and r.version = p.version) online, p.created_at "
                + "from cad_skill_package p where p.skill_id = ? and p.version = ? and not exists "
                + "(select 1 from cad_skill_withdrawal w where w.skill_id = p.skill_id and w.version = p.version)",
            (row, index) -> new Release(JSON.parseObject(row.getString("manifest"), Manifest.class),
                row.getString("sha256"), row.getLong("size_bytes"), row.getBoolean("online"),
                row.getObject("created_at", LocalDateTime.class)), id, version).stream().findFirst().orElse(null);
    }

    public boolean wasPublished(String id, String version)
    {
        Integer count = jdbc.queryForObject("select count(*) from cad_skill_publication_history where skill_id = ? and version = ?",
            Integer.class, id, version);
        return count != null && count > 0;
    }

    public byte[] downloadCatalogPackage(String id, String version)
    {
        return jdbc.query("select artifact from cad_skill_package where skill_id = ? and version = ?",
            (row, index) -> row.getBytes(1), id, version).stream().findFirst().orElse(null);
    }

    public Manifest publishedManifest(String id, String version)
    {
        return jdbc.query("select p.manifest from cad_skill_package p join cad_skill_publication r "
                + "on r.skill_id = p.skill_id and r.version = p.version where p.skill_id = ? and p.version = ?",
            (row, index) -> JSON.parseObject(row.getString("manifest"), Manifest.class), id, version)
            .stream().findFirst().orElse(null);
    }

    static String sha256(byte[] bytes)
    {
        try
        {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        }
        catch (NoSuchAlgorithmException exception)
        {
            throw new IllegalStateException(exception);
        }
    }
}
