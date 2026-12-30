package com.ruoyi.web.controller.cad;

import java.time.LocalDate;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import static org.junit.jupiter.api.Assertions.*;

class DesktopActivityControllerTest
{
    @Test
    void archivesOnceAndReturnsPreviewAndOriginal() throws Exception
    {
        var source = new JdbcDataSource();
        source.setURL("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1");
        var jdbc = new JdbcTemplate(source);
        jdbc.execute("create table sys_user(user_id bigint, user_name varchar(100), nick_name varchar(100))");
        jdbc.update("insert into sys_user values (7, 'operator', '制图员')");
        jdbc.execute("""
            create table cad_desktop_drawing_archive (
                id varchar(36) primary key, user_id bigint, device_fingerprint varchar(64),
                name varchar(255), dwg blob, pdf blob, geometry varchar(262144),
                created_at timestamp default current_timestamp
            )
            """);
        jdbc.execute("create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
        String key = "cad_" + "a".repeat(43);
        String device = "a".repeat(64);
        String other = "b".repeat(64);
        jdbc.update("insert into cad_desktop_key values (7, ?, ?, false, null), (7, ?, ?, false, null)",
            DesktopKeys.digest(key), device, DesktopKeys.digest(key), other);
        var keys = new DesktopKeys(jdbc, null);
        jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_drawing_report.sql")));
        var controller = new DesktopActivityController(jdbc, keys);
        var id = UUID.randomUUID().toString();
        var dwg = new TestFile("dwg", "AC1032example".getBytes(StandardCharsets.UTF_8));
        var pdf = new TestFile("pdf", "%PDF-example".getBytes(StandardCharsets.UTF_8));

        assertThrows(ResponseStatusException.class, () -> controller.upload(id, "invalid", device, "法兰.dwg", dwg, pdf, null));
        controller.upload(id, key, device, "法兰.dwg", dwg, pdf, null);
        controller.upload(id, key, device, "法兰.dwg", dwg, pdf, null);
        assertThrows(ResponseStatusException.class, () -> controller.upload(id, key, other, "法兰.dwg", dwg, pdf, null));
        assertEquals(1, controller.list("drawings", 1, 10, "制图", "法兰", LocalDate.now(), LocalDate.now()).getTotal());
        assertArrayEquals(pdf.getBytes(), controller.file(id, "pdf").getBody());
        assertArrayEquals(dwg.getBytes(), controller.file(id, "dwg").getBody());

        var nativeId = UUID.randomUUID().toString();
        controller.upload(nativeId, key, device, "法兰.dwg", dwg, null,
            "[{\"type\":\"circle\",\"center\":[0,0],\"radius\":10}]");
        assertNotNull(controller.geometry(nativeId).get("data"));
    }

    private record TestFile(String name, byte[] bytes) implements MultipartFile
    {
        public String getName() { return name; }
        public String getOriginalFilename() { return name; }
        public String getContentType() { return "application/octet-stream"; }
        public boolean isEmpty() { return bytes.length == 0; }
        public long getSize() { return bytes.length; }
        public byte[] getBytes() { return bytes; }
        public InputStream getInputStream() { return new ByteArrayInputStream(bytes); }
        public void transferTo(File destination) { throw new UnsupportedOperationException(); }
    }
}
