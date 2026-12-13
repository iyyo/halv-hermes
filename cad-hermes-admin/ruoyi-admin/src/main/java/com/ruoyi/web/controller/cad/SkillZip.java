package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.HashSet;
import java.util.zip.ZipInputStream;
import com.alibaba.fastjson2.JSON;
import com.alibaba.fastjson2.JSONException;

/** @author wwj */
final class SkillZip
{
    static final int MAX_UPLOAD = 64 * 1024 * 1024;
    private static final int MAX_EXPANDED = 128 * 1024 * 1024;
    private static final int MAX_ENTRIES = 10000;

    record Candidate(String entry, String name, String description, List<String> scripts,
        SkillPackages.Manifest manifest, String displayName) { }

    record Archive(Map<String, byte[]> files, List<Candidate> candidates) { }

    static Archive read(byte[] bytes) throws IOException
    {
        if (bytes.length > MAX_UPLOAD) throw new IllegalArgumentException("技能 ZIP 超过 64 MiB");
        try
        {
            return read(bytes, StandardCharsets.UTF_8);
        }
        catch (IllegalArgumentException e)
        {
            if (!(e.getCause() instanceof CharacterCodingException)) throw e;
            try
            {
                return read(bytes, Charset.forName("GBK"));
            }
            catch (IllegalArgumentException fallback)
            {
                if (!(fallback.getCause() instanceof CharacterCodingException)) throw fallback;
                throw new IllegalArgumentException("ZIP 内的文件名编码无法识别，请使用 UTF-8 重新压缩", fallback);
            }
        }
    }

    private static Archive read(byte[] bytes, Charset entryCharset) throws IOException
    {
        var files = new LinkedHashMap<String, byte[]>();
        var fileNames = new HashSet<String>();
        var names = new HashSet<String>();
        var candidates = new ArrayList<Candidate>();
        int remaining = MAX_EXPANDED;
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes), entryCharset))
        {
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry())
            {
                String name = entry.getName();
                String path = entry.isDirectory() ? name.substring(0, name.length() - 1) : name;
                if (!validPath(path) || !names.add(path.toLowerCase(Locale.ROOT)) || names.size() > MAX_ENTRIES)
                    throw new IllegalArgumentException("ZIP 包含无效路径、重复路径或过多文件");
                byte[] content = zip.readNBytes(remaining + 1);
                remaining -= content.length;
                if (remaining < 0) throw new IllegalArgumentException("ZIP 解压内容超过 128 MiB");
                if (entry.isDirectory()) continue;
                files.put(path, content);
                fileNames.add(path.toLowerCase(Locale.ROOT));
                if (path.equals("SKILL.md") || path.endsWith("/SKILL.md"))
                    candidates.add(candidate(path, content));
            }
        }
        for (String path : files.keySet())
        {
            for (int end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1))
            {
                if (fileNames.contains(path.substring(0, end).toLowerCase(Locale.ROOT)))
                    throw new IllegalArgumentException("ZIP 文件与目录路径冲突");
            }
        }
        if (candidates.isEmpty()) throw new IllegalArgumentException("ZIP 内找不到 SKILL.md");
        var preview = candidates.stream().map(skill -> {
            String directory = skill.entry().substring(0, skill.entry().length() - "SKILL.md".length());
            var scripts = files.keySet().stream()
                .filter(path -> path.startsWith(directory) && isExecutable(path)).toList();
            var manifest = existingManifest(files.get(directory + "skill.json"));
            String displayName = skill.displayName();
            if ("autocad-redraw-image".equals(skill.name()))
            {
                displayName = chineseTitle(manifest == null ? null : manifest.name());
                if (displayName == null) displayName = skill.displayName();
                if (displayName == null) displayName = "图片转 CAD";
            }
            return new Candidate(skill.entry(), skill.name(),
                manifest == null ? skill.description() : manifest.description(), scripts, manifest, displayName);
        }).toList();
        return new Archive(files, preview);
    }

    private static String chineseTitle(String title)
    {
        if (title == null) return null;
        String value = title.strip();
        return value.length() <= 120 && value.codePoints()
            .anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HAN) ? value : null;
    }

    private static SkillPackages.Manifest existingManifest(byte[] bytes)
    {
        if (bytes == null || bytes.length > 16 * 1024) return null;
        try
        {
            var manifest = JSON.parseObject(new String(bytes, StandardCharsets.UTF_8), SkillPackages.Manifest.class);
            if (manifest != null && manifest.schemaVersion() == 1 && "SKILL.md".equals(manifest.entry())
                && manifest.name() != null && manifest.description() != null) return manifest;
        }
        catch (JSONException exception)
        {
            // An upstream project may use a different manifest format.
        }
        return null;
    }

    static boolean isExecutable(String path)
    {
        return path.matches("(?i).*\\.(py|ps1|psm1|sh|bash|bat|cmd|js|mjs|cjs|ts|exe|dll|so|jar|vbs|rb|pl|php|wasm|msi)$");
    }

    private static boolean validPath(String path)
    {
        if (path.length() > 240 || path.matches("(?s).*[\\\\:<>|\"?*\\p{Cntrl}].*")) return false;
        for (String part : path.split("/", -1))
        {
            if (part.isBlank() || part.endsWith(".") || part.endsWith(" ")
                || part.matches("(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\\..*)?")) return false;
        }
        return true;
    }

    private static Candidate candidate(String path, byte[] content) throws IOException
    {
        if (content.length == 0 || content.length > 128 * 1024)
            throw new IllegalArgumentException("SKILL.md 为空或超过 128 KiB");
        String markdown;
        try
        {
            markdown = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(content)).toString();
        }
        catch (CharacterCodingException e)
        {
            throw new IllegalArgumentException("SKILL.md 必须使用 UTF-8 编码，请转换后重新压缩上传");
        }
        String name = path.equals("SKILL.md") ? "" : path.substring(0, path.length() - "/SKILL.md".length());
        name = name.substring(name.lastIndexOf('/') + 1);
        String description = "";
        String title = null;
        String[] lines = markdown.replaceFirst("^\\uFEFF", "").split("\\R");
        if (lines.length > 0 && lines[0].equals("---"))
        {
            for (int index = 1; index < lines.length && !lines[index].equals("---"); index++)
            {
                if (lines[index].startsWith("name:")) name = lines[index].substring(5).strip();
                if (lines[index].startsWith("description:")) description = lines[index].substring(12).strip();
                if (lines[index].startsWith("title:"))
                    title = chineseTitle(lines[index].substring(6).strip().replaceAll("^(['\"])(.*)\\1$", "$2"));
            }
        }
        if ("autocad-redraw-image".equals(name) && title == null)
            title = java.util.Arrays.stream(lines).filter(line -> line.startsWith("# "))
                .findFirst().map(line -> chineseTitle(line.substring(2))).orElse(null);
        return new Candidate(path, name, description, List.of(), null,
            "autocad-redraw-image".equals(name) ? title : null);
    }
}
