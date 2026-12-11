package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;
import org.springframework.web.multipart.MultipartFile;

import com.ruoyi.common.config.RuoYiConfig;

/** Stores uploaded installers with immutable names and computes the update manifest fields. */
@Component
public class DesktopInstallerStorage
{
    private static final long MAX_INSTALLER_SIZE = 1024L * 1024 * 1024;
    private static final Logger LOGGER = LoggerFactory.getLogger(DesktopInstallerStorage.class);
    private final URI downloadOrigin;

    public DesktopInstallerStorage(@Value("${cad.desktop.download-origin}") String configuredOrigin)
    {
        downloadOrigin = URI.create(configuredOrigin);
        if (!"http".equals(downloadOrigin.getScheme()) || downloadOrigin.getHost() == null
            || downloadOrigin.getUserInfo() != null || downloadOrigin.getQuery() != null || downloadOrigin.getFragment() != null
            || (!downloadOrigin.getPath().isEmpty() && !"/".equals(downloadOrigin.getPath())))
        {
            throw new IllegalArgumentException("cad.desktop.download-origin 必须是 HTTP 源地址");
        }
    }

    record StoredInstaller(Path file, DesktopReleaseController.Release release) { }

    StoredInstaller store(String version, MultipartFile installer) throws IOException
    {
        String originalName = installer.getOriginalFilename();
        if (originalName == null || !originalName.toLowerCase(Locale.ROOT).endsWith(".exe") || installer.isEmpty())
        {
            throw new IllegalArgumentException("请选择 Windows EXE 安装包");
        }
        if (installer.getSize() > MAX_INSTALLER_SIZE)
        {
            throw new IllegalArgumentException("安装包不能超过 1 GB");
        }
        Path root = Path.of(RuoYiConfig.getProfile()).toAbsolutePath().normalize();
        Path directory = Files.createDirectories(root.resolve("desktop-installers"));
        String filename = "halv-cad-" + version + "-" + UUID.randomUUID() + ".exe";
        Path target = directory.resolve(filename);
        Path staging = Files.createDirectories(root.resolveSibling(root.getFileName() + "-desktop-staging"));
        Path temporary = Files.createTempFile(staging, "installer-", ".part");
        try
        {
            MessageDigest digest = sha512();
            long size;
            try (DigestInputStream input = new DigestInputStream(installer.getInputStream(), digest))
            {
                size = Files.copy(input, temporary, StandardCopyOption.REPLACE_EXISTING);
            }
            validateExecutable(temporary, size);
            String checksum = Base64.getEncoder().encodeToString(digest.digest());
            String url = downloadOrigin.resolve("/profile/desktop-installers/" + filename).toString();
            Files.move(temporary, target, StandardCopyOption.ATOMIC_MOVE);
            return new StoredInstaller(target, new DesktopReleaseController.Release(version, url, checksum, size));
        }
        finally
        {
            delete(temporary);
        }
    }

    void discard(StoredInstaller installer)
    {
        delete(installer.file());
    }

    Resource find(String filename)
    {
        if (!filename.matches("halv-cad-[0-9.]+-[0-9a-f-]{36}\\.exe"))
        {
            return null;
        }
        Path path = Path.of(RuoYiConfig.getProfile(), "desktop-installers", filename);
        return Files.isRegularFile(path) ? new FileSystemResource(path) : null;
    }

    private static void validateExecutable(Path path, long size) throws IOException
    {
        try (RandomAccessFile file = new RandomAccessFile(path.toFile(), "r"))
        {
            if (size >= 88 && file.readUnsignedShort() == 0x4d5a)
            {
                file.seek(60);
                long offset = Integer.toUnsignedLong(Integer.reverseBytes(file.readInt()));
                if (offset >= 64 && offset <= size - 24)
                {
                    file.seek(offset);
                    if (file.readInt() == 0x50450000) return;
                }
            }
        }
        throw new IllegalArgumentException("文件不是有效的 Windows EXE");
    }

    private static MessageDigest sha512()
    {
        try { return MessageDigest.getInstance("SHA-512"); }
        catch (NoSuchAlgorithmException exception) { throw new IllegalStateException("SHA-512 unavailable", exception); }
    }

    private static void delete(Path file)
    {
        try { Files.deleteIfExists(file); }
        catch (IOException exception) { LOGGER.warn("Failed to remove installer file {}", file, exception); }
    }
}
