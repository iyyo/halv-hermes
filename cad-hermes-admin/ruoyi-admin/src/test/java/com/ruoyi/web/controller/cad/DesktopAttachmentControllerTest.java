package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DesktopAttachmentControllerTest
{
    private static final byte[] BYTES = {0, 13, 10, (byte) 255};

    private static class Storage extends DesktopAttachmentStorage
    {
        boolean available = true;
        boolean fail;
        String objectKey;
        Path temporary;

        Storage() { super("halv-cad", "", ""); }
        @Override boolean configured() { return available; }
        @Override void store(Path source, String key) throws IOException
        {
            temporary = source;
            if (fail) throw new IOException("upstream failure");
            assertArrayEquals(BYTES, Files.readAllBytes(source));
            objectKey = key;
        }
    }

    private static DesktopAttachmentController controller(Storage storage)
    {
        DesktopKeys keys = new DesktopKeys(null, null)
        {
            @Override Long authorizedUser(String key, String device)
            {
                return "accepted".equals(key) && "device".equals(device) ? 42L : null;
            }
        };
        return new DesktopAttachmentController(keys, storage);
    }

    private static HttpServletRequest request(long length)
    {
        ByteArrayInputStream input = new ByteArrayInputStream(BYTES);
        ServletInputStream body = new ServletInputStream()
        {
            @Override public int read() { return input.read(); }
            @Override public boolean isFinished() { return input.available() == 0; }
            @Override public boolean isReady() { return true; }
            @Override public void setReadListener(ReadListener listener) { throw new UnsupportedOperationException(); }
        };
        return (HttpServletRequest) Proxy.newProxyInstance(HttpServletRequest.class.getClassLoader(),
            new Class<?>[] {HttpServletRequest.class}, (proxy, method, args) -> switch (method.getName())
            {
                case "getContentLengthLong" -> length;
                case "getInputStream" -> body;
                default -> throw new UnsupportedOperationException(method.getName());
            });
    }

    private static String digest() throws Exception
    {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(BYTES));
    }

    @Test void archivesVerifiedBytesUnderAuthenticatedUserAndRemovesTemporaryFile() throws Exception
    {
        Storage storage = new Storage();
        var result = controller(storage).upload("file", digest(), "阀门.dwg", "accepted", "device", request(4));
        assertEquals(204, result.getStatusCode().value());
        assertEquals("desktop/attachments/42/file/" + digest() + "/阀门.dwg", storage.objectKey);
        assertFalse(Files.exists(storage.temporary));
        assertEquals(204, controller(storage).upload("image", digest(), "图.png", "accepted", "device", request(-1))
            .getStatusCode().value());
    }

    @Test void rejectsUnauthorizedInvalidAndOversizedRequestsBeforeStorage() throws Exception
    {
        Storage storage = new Storage();
        var api = controller(storage);
        assertEquals(401, api.upload("file", digest(), "a", null, "device", request(4)).getStatusCode().value());
        assertEquals(401, api.upload("file", digest(), "a", "accepted", "other", request(4)).getStatusCode().value());
        assertEquals(400, api.upload("other", digest(), "a", "accepted", "device", request(4)).getStatusCode().value());
        assertEquals(400, api.upload("file", "bad", "a", "accepted", "device", request(4)).getStatusCode().value());
        assertEquals(400, api.upload("file", digest(), "../a", "accepted", "device", request(4)).getStatusCode().value());
        assertEquals(413, api.upload("file", digest(), "a", "accepted", "device", request(1073741825L))
            .getStatusCode().value());
        assertNull(storage.objectKey);
    }

    @Test void rejectsDigestMismatchAndTruncatedBodies() throws Exception
    {
        Storage storage = new Storage();
        var api = controller(storage);
        assertEquals(400, api.upload("file", "a".repeat(64), "a", "accepted", "device", request(4))
            .getStatusCode().value());
        assertEquals(400, api.upload("file", digest(), "a", "accepted", "device", request(5)).getStatusCode().value());
        assertNull(storage.objectKey);
    }

    @Test void returnsFailureWhenConfigurationOrUpstreamIsUnavailable() throws Exception
    {
        Storage storage = new Storage();
        storage.available = false;
        var api = controller(storage);
        assertEquals(503, api.upload("file", digest(), "a", "accepted", "device", request(4)).getStatusCode().value());
        storage.available = true;
        storage.fail = true;
        assertEquals(502, api.upload("file", digest(), "a", "accepted", "device", request(4)).getStatusCode().value());
        assertFalse(Files.exists(storage.temporary));
    }
}
