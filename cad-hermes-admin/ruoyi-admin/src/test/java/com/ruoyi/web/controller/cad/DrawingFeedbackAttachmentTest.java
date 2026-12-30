package com.ruoyi.web.controller.cad;

import com.ruoyi.web.controller.cad.DrawingFeedbackService.Category;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Detail;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Ticket;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import java.util.zip.CRC32;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingFeedbackAttachmentTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String KEY = "cad_" + "t".repeat(43);
    private static final String PNG = "image/png";
    private static final String JPEG = "image/jpeg";
    private final String drawing = UUID.randomUUID().toString();
    private final String requestId = UUID.randomUUID().toString();
    private final JsonMapper json = new JsonMapper();
    private JdbcTemplate jdbc;
    private DrawingFeedbackService service;
    private DrawingFeedbackController controller;
    private DrawingFeedbackAttachment png;

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(drawing, DEVICE);
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
              revoked boolean, expires_at timestamp)
            """);
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null)", DesktopKeys.digest(KEY), DEVICE);
        var interceptor = new TransactionInterceptor();
        interceptor.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        interceptor.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingFeedbackService(jdbc, json));
        proxy.addAdvice(interceptor);
        service = (DrawingFeedbackService) proxy.getProxy();
        controller = new DrawingFeedbackController(new DesktopKeys(jdbc, null), service);
        png = file("定位图.png", PNG, image("png", 12, 10));
    }

    private static byte[] image(String format, int width, int height) throws IOException
    {
        var output = new ByteArrayOutputStream();
        assertTrue(ImageIO.write(new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB), format, output));
        return output.toByteArray();
    }

    private static DrawingFeedbackAttachment file(String name, String mime, byte[] bytes)
    {
        return new DrawingFeedbackAttachment(name, mime, Base64.getEncoder().encodeToString(bytes));
    }

    private Create create(DrawingFeedbackAttachment file)
    {
        return new Create(requestId, drawing, Category.孔位, null, "首孔偏移", null, "正 X 轴", "ISSUE", file);
    }

    private void status(int expected, Executable action)
    {
        var error = assertThrows(ResponseStatusException.class, action);
        assertEquals(expected, error.getStatusCode().value());
        assertFalse(error.getMessage().contains(png.base64()));
    }

    private void invalid(DrawingFeedbackAttachment file)
    {
        status(400, () -> controller.create(KEY, DEVICE, create(file)));
    }

    @Test
    void returnsOnlyTheNameOutsideAnAuthorizedDetail()
    {
        var request = json.readValue(json.writeValueAsString(create(png)), Create.class);
        assertEquals(png, request.attachment());
        assertFalse(request.toString().contains(png.base64()));
        var receipt = controller.create(KEY, DEVICE, request);
        var ticket = (Ticket) receipt.get("data");
        assertEquals("ISSUE", ticket.rating());
        assertEquals(png.name(), ticket.attachmentName());
        var desktop = controller.desktopDetail(KEY, DEVICE, ticket.id(), drawing);
        var detail = (Detail) desktop.get("data");
        assertEquals(png, detail.attachment());
        assertEquals(detail, service.detail(2, ticket.id(), true));
        assertFalse(detail.toString().contains(png.base64()));
        var attachment = json.readTree(json.writeValueAsString(desktop)).path("data").path("attachment");
        assertEquals(png.name(), attachment.path("name").asText());
        assertEquals(PNG, attachment.path("mime").asText());
        assertEquals(png.base64(), attachment.path("base64").asText());
        // 仅在此用例的 H2 库移除图片列，验证两个列表均可独立查询。
        jdbc.execute("alter table cad_drawing_feedback drop column attachment_data");
        var own = service.own(1, DEVICE, drawing, 1);
        var queue = service.list(2, null, 1, 10);
        assertEquals(ticket, own.rows().get(0));
        assertEquals(ticket, queue.rows().get(0));
        for (Object value : new Object[] { receipt, own, queue }) {
            String body = json.writeValueAsString(value);
            assertTrue(body.contains("\"attachmentName\":\"定位图.png\""));
            assertFalse(body.contains("base64"));
            assertFalse(body.contains(png.base64()));
        }
    }

    @Test
    void comparesTheOriginalNameAndBytesWithoutReapplyingAnIssue() throws IOException
    {
        var ticket = service.create(1, DEVICE, create(png));
        service.rate(1, DEVICE, drawing, new DrawingRatingHistory.Request(UUID.randomUUID().toString(), "PASS"));
        assertEquals(ticket, service.create(1, DEVICE, create(png)));
        var renamed = new DrawingFeedbackAttachment("另一张.png", PNG, png.base64());
        var changed = file(png.name(), PNG, image("png", 12, 11));
        for (var other : new DrawingFeedbackAttachment[] { renamed, changed, null })
            status(409, () -> service.create(1, DEVICE, create(other)));
        assertEquals(1, service.list(2, null, 1, 10).total());
        assertEquals(png, service.detail(2, ticket.id(), true).attachment());
        assertEquals("PASS", service.rating(1, DEVICE, drawing).rating());
    }

    @Test
    void keepsRequestsWithoutAnAttachmentCompatible()
    {
        var legacy = new Create(requestId, drawing, Category.孔位, null, "首孔偏移", null, "正 X 轴", "ISSUE");
        var item = service.create(1, DEVICE, legacy);
        assertEquals(item, service.create(1, DEVICE, create(null)));
        assertNull(item.attachmentName());
        assertNull(service.desktopDetail(1, DEVICE, drawing, item.id()).attachment());
        status(409, () -> service.create(1, DEVICE, create(png)));
    }

    @Test
    void rollsBackTheImageAndTicketWhenRatingConflicts()
    {
        service.rate(1, DEVICE, drawing, new DrawingRatingHistory.Request(requestId, "PASS"));
        status(409, () -> controller.create(KEY, DEVICE, create(png)));
        assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_feedback", Integer.class));
        assertEquals("PASS", service.rating(1, DEVICE, drawing).rating());
    }

    @Test
    void requiresTheOriginalArchiveAndTenantBeforeReadingTheImage()
    {
        String id = service.create(1, DEVICE, create(png)).id();
        String other = UUID.randomUUID().toString();
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", other, DEVICE);
        status(401, () -> controller.create(null, DEVICE, create(png)));
        status(404, () -> service.create(1, "other", create(png)));
        status(404, () -> service.create(3, DEVICE, create(png)));
        status(401, () -> controller.desktopDetail(KEY, "b".repeat(64), id, drawing));
        status(404, () -> service.desktopDetail(1, "other", drawing, id));
        status(404, () -> service.desktopDetail(1, DEVICE, other, id));
        status(404, () -> service.desktopDetail(2, DEVICE, drawing, id));
        status(403, () -> service.detail(1, id, true));
        status(404, () -> service.detail(3, id, true));
        status(403, () -> service.detail(5, id, true));
        assertNull(service.detail(1, id, false).attachment());
        jdbc.update("update cad_desktop_drawing_archive set created_at='2000-01-01' where id=?", drawing);
        status(404, () -> controller.desktopDetail(KEY, DEVICE, id, drawing));
    }

    @Test
    void rejectsInvalidNamesAndNonStringOrMultipleAttachments()
    {
        for (String name : new String[] { null, "", "  ", ".", "..", "a/b", "..\\a.png", "C:a.png", "a\nb",
            "a\u0000b", "a".repeat(101) })
            invalid(new DrawingFeedbackAttachment(name, PNG, png.base64()));
        for (String value : new String[] { "[]", "true", "{\"name\":7}", "{\"mime\":true}", "{\"base64\":123}" })
            assertThrows(JacksonException.class, () -> json.readValue("{\"attachment\":" + value + "}", Create.class));
        assertEquals(0, service.own(1, DEVICE, drawing, 1).total());
    }

    @Test
    void rejectsFakeCorruptAndOversizedImages() throws IOException
    {
        for (String data : new String[] { null, "", "**==", "data:image/png;base64," + png.base64(), "YWJjZA==" })
            invalid(new DrawingFeedbackAttachment(png.name(), PNG, data));
        for (String mime : new String[] { null, JPEG, "image/svg+xml", "image/jpg" })
            invalid(new DrawingFeedbackAttachment(png.name(), mime, png.base64()));
        byte[] corrupt = image("png", 10, 10);
        invalid(file("图", PNG, Arrays.copyOf(corrupt, corrupt.length - 1)));
        corrupt[41] = 0; // 破坏 IDAT 压缩流，保留图片头和 IEND。
        invalid(file("图", PNG, corrupt));
        invalid(file("图", PNG, image("png", 4097, 1)));
        invalid(file("图", JPEG, image("jpeg", 1, 4097)));
        assertEquals(0, service.list(2, null, 1, 10).total());
        assertNull(service.rating(1, DEVICE, drawing).rating());
    }

    @Test
    void allowsBothDimensionLimitsAndTheFullFilenameLength() throws IOException
    {
        var jpg = file("图".repeat(100), JPEG, image("jpeg", 1, 4096));
        var ticket = service.create(1, DEVICE, create(jpg));
        assertEquals(jpg, service.desktopDetail(1, DEVICE, drawing, ticket.id()).attachment());
        var suggestion = new Create(UUID.randomUUID().toString(), drawing, Category.孔位, null, "建议", null, null,
            null, file("图", PNG, image("png", 4096, 1)));
        assertEquals("图", service.create(1, DEVICE, suggestion).attachmentName());
    }

    @Test
    void checksDecodedBytesEvenWhenTheEncodedLengthsAreIdentical() throws IOException
    {
        int limit = 1024 * 1024;
        var exact = file("截图.png", PNG, paddedPng(limit));
        var larger = file("截图.png", PNG, paddedPng(limit + 1));
        assertEquals(exact.base64().length(), larger.base64().length());
        invalid(larger);
        var ticket = service.create(1, DEVICE, create(exact));
        assertEquals(exact, service.detail(2, ticket.id(), true).attachment());
    }

    // 在 IEND 前插入带 CRC 的合法 tEXt 块，精确控制 PNG 字节数。
    private static byte[] paddedPng(int size) throws IOException
    {
        byte[] image = image("png", 1, 1);
        int end = image.length - 12;
        int length = size - image.length - 12;
        var output = ByteBuffer.allocate(size);
        output.put(image, 0, end).putInt(length);
        output.putInt(0x74455874).put((byte) 'k').put((byte) 0);
        Arrays.fill(output.array(), output.position(), size - 16, (byte) 'x');
        var crc = new CRC32();
        crc.update(output.array(), end + 4, length + 4);
        output.position(size - 16).putInt((int) crc.getValue()).put(image, end, 12);
        return output.array();
    }
}
