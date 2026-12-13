package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;
import java.nio.file.Files;
import java.util.zip.ZipFile;

import com.alibaba.fastjson2.JSON;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/** @author wwj */
@Component
@EnableScheduling
public class SkillReleases
{
    private static final String REPO = "Haruhi764/OmniCAD-Skill";
    private static final int MAX_WHEEL_BYTES = 4 * 1024 * 1024;
    private static final Pattern VERSION = Pattern.compile("[0-9]{1,8}\\.[0-9]{1,8}\\.[0-9]{1,8}");
    private final JdbcTemplate jdbc;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
        .followRedirects(HttpClient.Redirect.NORMAL).build();

    public SkillReleases(JdbcTemplate jdbc)
    {
        this.jdbc = jdbc;
    }

    record Release(String version, String source, String sha256, boolean online, long sizeBytes,
        java.time.LocalDateTime createdAt) { }

    List<Release> list(boolean onlineOnly)
    {
        return jdbc.query("select version, source, sha256, online, octet_length(artifact) size_bytes, created_at from cad_skill_release "
            + (onlineOnly ? "where online = true " : "") + "order by created_at desc, version desc",
            (row, index) -> new Release(row.getString("version"), row.getString("source"),
                row.getString("sha256"), row.getBoolean("online"), row.getLong("size_bytes"),
                row.getTimestamp("created_at").toLocalDateTime()));
    }

    @Transactional
    public boolean setOnline(String version, boolean online)
    {
        var versions = jdbc.queryForList("select version from cad_skill_release order by version for update", String.class);
        if (!versions.contains(version)) return false;
        if (online) jdbc.update("update cad_skill_release set online = false where online = true and version <> ?", version);
        return jdbc.update("update cad_skill_release set online = ? where version = ?", online, version) == 1;
    }

    Optional<byte[]> artifact(String version)
    {
        return jdbc.query("select artifact from cad_skill_release where version = ? and online = true",
            (row, index) -> row.getBytes(1), version).stream().findFirst();
    }

    static String filename(String version)
    {
        return "omnicad_skill-" + version + "-py3-none-any.whl";
    }

    boolean upload(String version, String name, InputStream content) throws IOException
    {
        if (!VERSION.matcher(version).matches() || !filename(version).equals(name))
            throw new IllegalArgumentException("请选择与版本号一致的 OmniCAD .whl 安装包");
        return insert(version, "upload", readLimited(content, MAX_WHEEL_BYTES), null);
    }

    @Scheduled(cron = "${cad.skills.sync-cron:0 0 3 * * MON}", zone = "${cad.skills.sync-zone:Asia/Shanghai}")
    public void scheduledSync()
    {
        try
        {
            sync("scheduled");
        }
        catch (IOException | IllegalArgumentException exception)
        {
            LoggerFactory.getLogger(SkillReleases.class).warn("OmniCAD GitHub release synchronization failed", exception);
        }
    }

    java.util.Map<String, Object> latestSync()
    {
        return jdbc.queryForList("select trigger_type as triggerType, result, version, checked_at as checkedAt "
            + "from cad_skill_sync_run order by id desc limit 1").stream().findFirst().orElse(null);
    }

    boolean sync(String trigger) throws IOException
    {
        try
        {
            var result = checkGitHub();
            recordSync(trigger, result.imported() ? "imported" : "unchanged", result.version());
            return result.imported();
        }
        catch (IOException | IllegalArgumentException | com.alibaba.fastjson2.JSONException exception)
        {
            recordSync(trigger, "failed", null);
            if (exception instanceof IOException io) throw io;
            throw new IOException("Invalid OmniCAD release", exception);
        }
    }

    private void recordSync(String trigger, String result, String version)
    {
        jdbc.update("insert into cad_skill_sync_run(trigger_type, result, version) values (?, ?, ?)", trigger, result, version);
    }

    private record SyncResult(String version, boolean imported) { }

    private SyncResult checkGitHub() throws IOException
    {
        String release = new String(fetch("https://api.github.com/repos/" + REPO + "/releases/latest", 262144), StandardCharsets.UTF_8);
        String tag = JSON.parseObject(release).getString("tag_name");
        if (tag == null || !tag.startsWith("v") || !VERSION.matcher(tag.substring(1)).matches())
            throw new IOException("Unsupported OmniCAD release tag");
        String version = tag.substring(1);
        if (Boolean.TRUE.equals(jdbc.queryForObject("select exists(select 1 from cad_skill_release where version = ?)",
            Boolean.class, version))) return new SyncResult(version, false);
        String base = "https://github.com/" + REPO + "/releases/download/" + tag + "/";
        String name = filename(version);
        String sums = new String(fetch(base + "SHA256SUMS.txt", 65536), StandardCharsets.UTF_8);
        var checksum = Pattern.compile("(?im)^([a-f0-9]{64})[ \\t]+\\*?" + Pattern.quote(name) + "[ \\t]*\\r?$").matcher(sums);
        if (!checksum.find()) throw new IOException("OmniCAD wheel checksum is missing");
        return new SyncResult(version, insert(version, "github", fetch(base + name, MAX_WHEEL_BYTES), checksum.group(1)));
    }

    private boolean insert(String version, String source, byte[] bytes, String expected) throws IOException
    {
        String digest = sha256(bytes);
        if (expected != null && !digest.equalsIgnoreCase(expected)) throw new IOException("OmniCAD wheel checksum mismatch");
        String prefix = "omnicad_skill-" + version + ".dist-info/";
        var temporary = Files.createTempFile("omnicad-wheel-", ".whl");
        try
        {
            Files.write(temporary, bytes);
            try (var zip = new ZipFile(temporary.toFile()))
            {
                if (zip.getEntry(prefix + "WHEEL") == null || zip.getEntry(prefix + "METADATA") == null)
                    throw new IllegalArgumentException("文件不是对应版本的 OmniCAD wheel");
            }
        }
        catch (java.util.zip.ZipException exception)
        {
            throw new IllegalArgumentException("文件不是有效的 wheel", exception);
        }
        finally
        {
            Files.deleteIfExists(temporary);
        }
        try
        {
            jdbc.update("insert into cad_skill_release(version, source, sha256, artifact) values (?, ?, ?, ?)",
                version, source, digest, bytes);
            return true;
        }
        catch (DuplicateKeyException duplicate)
        {
            return false;
        }
    }

    private byte[] fetch(String url, int limit) throws IOException
    {
        var request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(30))
            .header("User-Agent", "HALV-CAD").build();
        try
        {
            var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
            try (var body = response.body())
            {
                if (response.statusCode() != 200) throw new IOException("GitHub returned HTTP " + response.statusCode());
                return readLimited(body, limit);
            }
        }
        catch (InterruptedException exception)
        {
            Thread.currentThread().interrupt();
            throw new IOException("GitHub request interrupted", exception);
        }
    }

    private static byte[] readLimited(InputStream input, int max) throws IOException
    {
        byte[] bytes = input.readNBytes(max + 1);
        if (bytes.length == 0 || bytes.length > max) throw new IllegalArgumentException("文件为空或超过大小限制");
        return bytes;
    }

    private static String sha256(byte[] bytes)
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
