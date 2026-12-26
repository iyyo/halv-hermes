package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import jakarta.servlet.http.HttpServletRequest;
import com.ruoyi.common.annotation.Anonymous;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Accepts device-authenticated bytes and acknowledges a verified Qiniu upload.
 * @author wwj
 */
@RestController
public class DesktopAttachmentController
{
    private static final long FILE_LIMIT = 1024L * 1024 * 1024;
    private final DesktopKeys keys;
    private final DesktopAttachmentStorage storage;

    public DesktopAttachmentController(DesktopKeys keys, DesktopAttachmentStorage storage)
    {
        this.keys = keys;
        this.storage = storage;
    }

    @Anonymous
    @PutMapping(path = "/cad/desktop/attachments/{kind}/{digest}", consumes = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public ResponseEntity<Void> upload(@PathVariable String kind, @PathVariable String digest,
        @RequestParam String name,
        @RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        HttpServletRequest request) throws NoSuchAlgorithmException
    {
        Long userId = keys.authorizedUser(key, device);
        if (userId == null) return ResponseEntity.status(401).build();
        if (!("file".equals(kind) || "image".equals(kind)) || !digest.matches("[a-f0-9]{64}")
            || name.isBlank() || name.length() > 255 || name.equals(".") || name.equals("..")
            || name.chars().anyMatch(c -> c < 32 || c == 127 || c == '/' || c == '\\'))
            return ResponseEntity.badRequest().build();
        if (request.getContentLengthLong() > FILE_LIMIT) return ResponseEntity.status(413).build();
        if (!storage.configured()) return ResponseEntity.status(503).build();
        Path temporary = null;
        try
        {
            temporary = Files.createTempFile("cad-attachment-", ".upload");
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            long length = copy(request.getInputStream(), temporary, hash);
            if (length > FILE_LIMIT) return ResponseEntity.status(413).build();
            if (request.getContentLengthLong() >= 0 && length != request.getContentLengthLong()
                || !HexFormat.of().formatHex(hash.digest()).equals(digest))
                return ResponseEntity.badRequest().build();
            storage.store(temporary, "desktop/attachments/" + userId + "/" + kind + "/" + digest + "/" + name);
            return ResponseEntity.noContent().build();
        }
        catch (IOException exception)
        {
            org.slf4j.LoggerFactory.getLogger(DesktopAttachmentController.class)
                .warn("desktop_attachment_upload_failed type={}", exception.getClass().getSimpleName());
            return ResponseEntity.status(502).build();
        }
        finally
        {
            if (temporary != null)
            {
                try { Files.deleteIfExists(temporary); }
                catch (IOException exception)
                {
                    org.slf4j.LoggerFactory.getLogger(DesktopAttachmentController.class)
                        .warn("desktop_attachment_cleanup_failed type={}", exception.getClass().getSimpleName());
                }
            }
        }
    }

    private static long copy(InputStream input, Path target, MessageDigest hash) throws IOException
    {
        long length = 0;
        byte[] buffer = new byte[65536];
        try (var output = Files.newOutputStream(target))
        {
            int count;
            while ((count = input.read(buffer)) != -1)
            {
                length += count;
                if (length > FILE_LIMIT) return length;
                hash.update(buffer, 0, count);
                output.write(buffer, 0, count);
            }
        }
        return length;
    }
}
