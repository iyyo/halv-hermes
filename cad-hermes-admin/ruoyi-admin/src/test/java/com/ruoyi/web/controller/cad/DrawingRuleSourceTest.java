package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.model.LoginUser;
import com.ruoyi.web.controller.cad.DrawingRuleSourceService.Metadata;
import com.ruoyi.web.controller.cad.DrawingRuleSourceService.Source;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Set;
import java.util.UUID;
import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRuleSourceTest
{
    private static final Metadata META = new Metadata("STANDARD", "V1", "A", "REVIEWED", "第 2 页\n图 1");
    private static final Upload DXF = upload("阀杆.DXF",
        "0\nSECTION\n2\nENTITIES\n0\nTEXT\n1\n方头 12 mm\n0\nENDSEC\n0\nEOF\n");
    private static final Upload PDF = upload("企标.pdf", "%PDF-1.4\nBT (12 mm) Tj ET\n%%EOF");
    private final JsonMapper json = new JsonMapper();
    private JdbcTemplate jdbc;
    private DrawingRuleSourceService service;

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(uuid(), "device");
        for (String sql : Files.readString(Path.of("../sql/cad_hermes_rule_source.sql")).split(";")) {
            if (!sql.isBlank()) jdbc.execute(sql);
        }
        var interceptor = new TransactionInterceptor();
        interceptor.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        interceptor.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingRuleSourceService(jdbc, new DrawingFeedbackService(jdbc, json)));
        proxy.addAdvice(interceptor);
        service = (DrawingRuleSourceService) proxy.getProxy();
    }

    @AfterEach
    void close()
    {
        SecurityContextHolder.clearContext();
        jdbc.execute("shutdown");
    }

    @Test
    void checksMembershipAndExactSeriesBeforeUsingSource()
    {
        status(403, () -> service.upload(1L, uuid(), META, DXF));
        status(403, () -> service.list(5L, 1, 20, null));
        var source = service.upload(2L, uuid(), META, DXF);
        assertEquals("方头 12 mm", source.preview());
        assertEquals(source, service.detail(4L, source.id()));
        status(404, () -> service.detail(3L, source.id()));
        status(404, () -> service.file(3L, source.id()));
        status(404, () -> service.retry(3L, source.id(), uuid()));
        assertEquals(0, service.list(3L, 1, 20, null).total());
        assertNotEquals(source.id(), service.upload(3L, uuid(), META, DXF).id());
        DrawingRuleSourceService.requireSource(jdbc, 10, source.id(), "V1");
        status(400, () -> DrawingRuleSourceService.requireSource(jdbc, 10, source.id(), "v1"));
        status(400, () -> DrawingRuleSourceService.requireSource(jdbc, 11, source.id(), "V1"));
        var obsolete = new Metadata("DRAWING", "V1", "B", "VOID", "1");
        var historical = service.upload(2L, uuid(), obsolete, PDF);
        status(400, () -> DrawingRuleSourceService.requireSource(jdbc, 10, historical.id(), "V1"));
        assertArrayEquals(PDF.bytes(), service.file(2L, historical.id()).bytes());
        jdbc.update("update cad_feedback_member set can_manage=false where user_id=2");
        status(403, () -> service.file(2L, source.id()));
    }

    @Test
    void deduplicatesAndRollsBackWhenRequestOrOriginConflicts()
    {
        String request = uuid();
        var source = service.upload(2L, request, META, DXF);
        assertEquals(source, service.upload(2L, request, META, DXF));
        var renamed = new Upload("副本.dxf", DXF.bytes());
        assertEquals(source, service.upload(4L, uuid(), META, renamed));
        status(409, () -> service.upload(2L, request, META, renamed));
        status(409, () -> service.upload(2L, request, META, PDF));
        status(409, () -> service.retry(2L, source.id(), request));
        var other = new Metadata("STANDARD", "V2", "A", "PRODUCTION", "1");
        status(409, () -> service.upload(2L, uuid(), other, DXF));
        assertEquals(1, service.list(2L, 1, 50, null).total());
        assertEquals(source, service.detail(2L, source.id()));
        assertEquals(2, jdbc.queryForObject("select count(*) from cad_rule_source_request", Integer.class));
    }

    @Test
    void keepsOriginalWhenPreviewIsUnavailableAndRetriesFromStoredBytes()
    {
        var dwg = upload("阀杆.dwg", "AC1032\u0000\u0000");
        var item = service.upload(2L, uuid(), META, dwg);
        assertTrue(json.valueToTree(item).path("preview").isNull());
        assertNull(service.retry(2L, item.id(), uuid()).preview());
        assertArrayEquals(dwg.bytes(), service.file(2L, item.id()).bytes());
        var readable = service.upload(2L, uuid(), META, PDF);
        jdbc.update("update cad_rule_source set preview=null where id=?", readable.id());
        String request = uuid();
        var parsed = service.retry(2L, readable.id(), request);
        assertEquals("12 mm", parsed.preview());
        assertEquals(parsed, service.retry(2L, readable.id(), request));
        status(409, () -> service.retry(2L, item.id(), request));
        jdbc.update("update cad_rule_source set original_data=? where id=?", DXF.bytes(), readable.id());
        status(409, () -> service.file(2L, readable.id()));
        status(409, () -> service.retry(2L, readable.id(), uuid()));
        assertEquals(parsed, service.detail(2L, readable.id()));
    }

    @Test
    void returnsOnlySourceFieldsAndDownloadsAnAttachmentAsCurrentUser()
    {
        var login = new LoginUser(2L, 10L, null, Set.of("cad:rule:list", "cad:rule:edit"));
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(login, null));
        var controller = new DrawingRuleSourceController(service);
        var receipt = controller.upload(DXF, uuid(), "FRAME", "V1", "B", "PRODUCTION", "图 2");
        assertEquals(200, receipt.get("code"));
        var source = (Source) receipt.get("data");
        var duplicate = controller.upload(DXF, uuid(), "FRAME", "V1", "B", "PRODUCTION", "图 2");
        assertEquals("相同文件已入库，已定位到原资料", duplicate.get("msg"));
        assertEquals(source, duplicate.get("data"));
        assertEquals(source, controller.detail(source.id()).get("data"));
        var data = json.valueToTree(controller.list(1, 20, null)).path("data");
        assertEquals(1, data.path("total").asInt());
        var row = data.path("rows").get(0);
        assertEquals(10, row.size());
        assertEquals(source.id(), row.path("id").stringValue());
        assertEquals(SkillPackages.sha256(DXF.bytes()), row.path("sha256").stringValue());
        assertTrue(row.path("createdAt").isString());
        var result = controller.file(source.id());
        assertArrayEquals(DXF.bytes(), result.getBody());
        assertEquals(MediaType.APPLICATION_OCTET_STREAM, result.getHeaders().getContentType());
        assertTrue(result.getHeaders().getContentDisposition().isAttachment());
        assertEquals(DXF.name(), result.getHeaders().getContentDisposition().getFilename());
        assertEquals("nosniff", result.getHeaders().getFirst("X-Content-Type-Options"));
        assertEquals("no-store", result.getHeaders().getCacheControl());
    }

    @Test
    void filtersBeforePagingWithoutReadingOriginals()
    {
        var first = service.upload(2L, uuid(), META, DXF);
        var second = service.upload(2L, uuid(), META, PDF);
        jdbc.execute("alter table cad_rule_source drop column original_data");
        assertEquals(second, service.list(2L, 1, 1, null).rows().get(0));
        assertEquals(first, service.list(2L, 2, 1, "v1").rows().get(0));
        assertEquals(1, service.list(2L, 1, 1, "阀杆").total());
        assertEquals(0, service.list(2L, 1, 1, "%").total());
        assertTrue(service.list(2L, 3, 1, null).rows().isEmpty());
        status(400, () -> service.list(2L, 0, 1, null));
        status(400, () -> service.list(2L, 1, 0, null));
        status(400, () -> service.list(2L, 1, 51, null));
    }

    @Test
    void rejectsUnsafeOrMislabeledFilesAndInvalidMetadata()
    {
        for (String name : new String[] {"../a.dxf", "a\\b.dxf", "a\r\n.dxf", "x.exe", "x.pdf", "x.docx", "x.xls"}) {
            status(400, () -> service.upload(2L, uuid(), META, new Upload(name, DXF.bytes())));
        }
        status(400, () -> service.upload(2L, uuid(), META, upload("空.pdf", "")));
        status(400, () -> service.upload(2L, "abc", META, PDF));
        for (var invalid : new Metadata[] {
            new Metadata("IMAGE", "V1", "A", "REVIEWED", "1"),
            new Metadata("FRAME", "V1", "A", "DRAFT", "1"),
            new Metadata("FRAME", "a".repeat(65), "A", "PRODUCTION", "1"),
            new Metadata("FRAME", "V1", "A", "PRODUCTION", " ")}) {
            status(400, () -> service.upload(2L, uuid(), invalid, PDF));
        }
        int max = 8 * 1024 * 1024;
        status(413, () -> DrawingRuleSourceFile.read(new Upload("x.pdf", Arrays.copyOf(PDF.bytes(), max + 1))));
        assertEquals(max, DrawingRuleSourceFile.read(new Upload("x.pdf", Arrays.copyOf(PDF.bytes(), max))).bytes().length);
        assertEquals(0, service.list(2L, 1, 20, null).total());
    }

    @Test
    void previewsWordAndExcelAndRejectsWrongOfficeContainer() throws Exception
    {
        for (var workbook : new org.apache.poi.ss.usermodel.Workbook[] {new HSSFWorkbook(), new XSSFWorkbook()}) {
            try (workbook; var out = new ByteArrayOutputStream()) {
                workbook.createSheet().createRow(0).createCell(0).setCellValue("尺寸 12");
                workbook.write(out);
                String name = workbook instanceof HSSFWorkbook ? "企标.xls" : "企标.xlsx";
                assertEquals("尺寸 12", service.upload(2L, uuid(), META, new Upload(name, out.toByteArray())).preview());
                status(400, () -> service.upload(2L, uuid(), META, new Upload("假.docx", out.toByteArray())));
            }
        }
        var out = new ByteArrayOutputStream();
        try (var document = new XWPFDocument()) {
            document.createParagraph().createRun().setText("对边尺寸");
            document.write(out);
        }
        assertEquals("对边尺寸", service.upload(2L, uuid(), META, new Upload("企标.docx", out.toByteArray())).preview());
    }

    private static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    private static void status(int expected, Executable action)
    {
        var error = assertThrows(ResponseStatusException.class, action);
        assertEquals(expected, error.getStatusCode().value());
    }

    private static Upload upload(String name, String text)
    {
        return new Upload(name, text.getBytes(StandardCharsets.UTF_8));
    }

    private record Upload(String name, byte[] bytes) implements MultipartFile
    {
        public String getName() { return "file"; }
        public String getOriginalFilename() { return name; }
        public String getContentType() { return "application/octet-stream"; }
        public boolean isEmpty() { return bytes.length == 0; }
        public long getSize() { return bytes.length; }
        public byte[] getBytes() { return bytes; }
        public InputStream getInputStream() { return new ByteArrayInputStream(bytes); }
        public void transferTo(File file) { throw new UnsupportedOperationException(); }
    }
}
