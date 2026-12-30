package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRuleUsageTest extends DrawingRuleTestFixture
{
    private static final String DEVICE = "a".repeat(64);
    private static final String KEY = "cad_" + "u".repeat(43);
    private static final String OTHER_KEY = "cad_" + "v".repeat(43);
    private static final String GEOMETRY = """
        [{"type":"circle","center":[0,0],"radius":10}]
        """;
    private static final Dwg ORIGINAL = new Dwg("AC1032-stem-A");
    private static final Dwg CHANGED = new Dwg("AC1032-stem-B");
    private final String job = uuid();
    private DesktopActivityController controller;

    @BeforeEach
    void prepareArchive()
    {
        // 补齐反馈夹具的归档表，保留发布规则所需的工单原图。
        jdbc.execute("alter table cad_desktop_drawing_archive alter column id set not null");
        jdbc.execute("alter table cad_desktop_drawing_archive add primary key (id)");
        jdbc.execute("alter table cad_desktop_drawing_archive add name varchar(255)");
        jdbc.execute("alter table cad_desktop_drawing_archive add dwg blob");
        jdbc.execute("alter table cad_desktop_drawing_archive add pdf blob");
        jdbc.execute("alter table cad_desktop_drawing_archive add geometry varchar(262144)");
        jdbc.execute("alter table cad_desktop_drawing_archive alter column created_at set default current_timestamp(3)");
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
                revoked boolean, expires_at timestamp)
            """);
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null),(3,?,?,false,null)",
            DesktopKeys.digest(KEY), DEVICE, DesktopKeys.digest(OTHER_KEY), DEVICE);
        var transactions = new TransactionInterceptor();
        transactions.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        transactions.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DesktopActivityController(jdbc, new DesktopKeys(jdbc, null)));
        proxy.addAdvice(transactions);
        controller = (DesktopActivityController) proxy.getProxy();
    }

    private void upload(String key, Dwg dwg, String usage) throws IOException
    {
        var result = controller.upload(job, key, DEVICE, "阀杆.dwg", dwg, null, GEOMETRY, usage);
        assertEquals(200, result.get("code"));
    }

    private ObjectNode unmatched()
    {
        return scope().putNull("releaseId").put("version", 0).put("side", 12.125);
    }

    private ObjectNode usage(JsonNode release)
    {
        return scope().put("releaseId", id(release)).put("version", release.path("version").asInt())
            .put("side", release.path("side").decimalValue());
    }

    private void assertCounts(int archives, int usages)
    {
        assertEquals(archives, jdbc.queryForObject("select count(*) from cad_desktop_drawing_archive where id=?",
            Integer.class, job));
        assertEquals(usages, jdbc.queryForObject("select count(*) from cad_rule_usage where job_id=?", Integer.class, job));
    }

    private void assertSnapshot(ObjectNode expected)
    {
        assertCounts(1, 1);
        assertArrayEquals(ORIGINAL.getBytes(), controller.file(job, "dwg").getBody());
        var stored = jdbc.queryForObject("""
            select tenant_id, series, operation_name, end_side, release_id, version, side
            from cad_rule_usage where job_id=?
            """, (row, index) -> {
                assertEquals(10, row.getLong("tenant_id"));
                assertEquals(SERIES, row.getString("series"));
                assertEquals(OPERATION, row.getString("operation_name"));
                assertEquals("left", row.getString("end_side"));
                assertEquals(expected.path("version").asInt(), row.getInt("version"));
                assertEquals(expected.path("side").asDouble(), row.getDouble("side"));
                return row.getString("release_id");
            }, job);
        assertEquals(expected.path("releaseId").stringValue(null), stored);
    }

    @Test
    void legacyUploadReplaysButCannotAcquireUsageOrReplaceTheDrawing() throws IOException
    {
        upload(KEY, ORIGINAL, null);
        upload(KEY, ORIGINAL, null);
        expectStatus(409, () -> upload(KEY, ORIGINAL, unmatched().toString()));
        expectStatus(409, () -> upload(KEY, CHANGED, null));
        assertCounts(1, 0);
        assertArrayEquals(ORIGINAL.getBytes(), controller.file(job, "dwg").getBody());
    }

    @Test
    void explicitUnmatchedScopeReplaysWithItsActualSide() throws IOException
    {
        var input = unmatched();
        upload(KEY, ORIGINAL, input.toString());
        upload(KEY, ORIGINAL, input.toString());
        expectStatus(409, () -> upload(KEY, ORIGINAL, unmatched().put("side", 13).toString()));
        expectStatus(409, () -> upload(KEY, ORIGINAL, unmatched().put("end", "right").toString()));
        expectStatus(409, () -> upload(KEY, CHANGED, input.toString()));
        assertSnapshot(input);
    }

    @Test
    void replayAfterANewReleaseKeepsTheOriginalVersionAndAffectedDrawing() throws IOException
    {
        var first = publish(12.345, 0);
        var original = usage(first);
        upload(KEY, ORIGINAL, original.toString());
        var second = publish(14, 1);
        upload(KEY, ORIGINAL, original.toString());
        expectStatus(409, () -> upload(KEY, ORIGINAL, usage(second).toString()));
        expectStatus(409, () -> upload(KEY, ORIGINAL, unmatched().toString()));
        expectStatus(409, () -> upload(KEY, CHANGED, original.toString()));
        assertSnapshot(original);
        var affected = rules.detail(4, second.path("candidateId").stringValue()).path("affected");
        assertEquals(1, affected.size());
        assertEquals(job, affected.get(0).stringValue());
    }

    @Test
    void cannotArchiveAFutureReleaseBeforeTheFirstEffectiveDay()
    {
        var tomorrow = DrawingRuleQueries.today().plusDays(1);
        var future = proposal(resolvedTicket(), 12, 0).put("validFrom", tomorrow.toString());
        var release = rules.release(2, publication(approved(future), 0));
        assertTrue(resolve(1, scope()).isNull());
        expectStatus(409, () -> upload(KEY, ORIGINAL, usage(release).toString()));
        assertCounts(0, 0);
    }

    @Test
    void offlineArchiveAndRetryKeepExpiredAndCancelledHistory() throws IOException
    {
        var release = publish(12, 0);
        var input = usage(release);
        rules.release(2, rollback(release, 0));
        jdbc.update("update cad_rule_release set valid_until=? where id=?", DrawingRuleQueries.today().minusDays(1), id(release));
        upload(KEY, ORIGINAL, input.toString());
        upload(KEY, ORIGINAL, input.toString());
        assertSnapshot(input);
        assertTrue(resolve(1, scope()).isNull());
        assertEquals(job, rules.usage(2, id(release), 1, 10).at("/rows/0/jobId").stringValue());
    }

    @Test
    void rejectsAmbiguousReleaseReferencesBeforeSavingTheDrawing()
    {
        var input = usage(publish(12, 0)).toString();
        String duplicate = "{\"version\":0," + input.substring(1);
        expectStatus(400, () -> upload(KEY, ORIGINAL, duplicate));
        expectStatus(400, () -> upload(KEY, ORIGINAL, input + " {}"));
        assertCounts(0, 0);
    }

    @Test
    void unmatchedArchiveRequiresTheSameScopeAsDesktopResolution()
    {
        for (String series : List.of("\u00a0", "\ufeff", "阀杆-A\u202f", "阀\n杆-A"))
        {
            var input = unmatched().put("series", series);
            expectStatus(400, () -> upload(KEY, ORIGINAL, input.toString()));
            assertCounts(0, 0);
        }
    }

    @Test
    void malformedUsageAndNegativeValuesLeaveBothTablesEmpty()
    {
        for (String input : List.of("{", "[]", "{}", "null",
            unmatched().put("version", -1).toString(),
            unmatched().put("version", 1).toString(),
            unmatched().put("releaseId", uuid()).toString(),
            unmatched().put("version", 1).put("releaseId", "bad-id").toString(),
            unmatched().put("side", -1).toString(),
            unmatched().put("side", 12.1234).toString(),
            unmatched().put("side", "12").toString(),
            unmatched().put("end", "both").toString())) {
            expectStatus(400, () -> upload(KEY, ORIGINAL, input));
            assertCounts(0, 0);
        }
    }

    @Test
    void rejectsTamperedOrForeignReleasesBeforeAcceptingTheCorrectSnapshot() throws IOException
    {
        var release = publish(12.345, 0);
        var input = usage(release);
        expectStatus(409, () -> upload(OTHER_KEY, ORIGINAL, input.toString()));
        assertCounts(0, 0);
        for (var changed : List.of(usage(release).put("side", 12.346), usage(release).put("version", 2),
            usage(release).put("series", "阀杆-B"), usage(release).put("operation", "粗铣"),
            usage(release).put("end", "right"), usage(release).put("releaseId", uuid()))) {
            expectStatus(409, () -> upload(KEY, ORIGINAL, changed.toString()));
            assertCounts(0, 0);
        }
        upload(KEY, ORIGINAL, input.toString());
        assertSnapshot(input);
    }

    @Test
    void failedUsageInsertRollsBackTheArchiveAndAllowsRetry() throws IOException
    {
        var input = usage(publish(12, 0));
        jdbc.execute("alter table cad_rule_usage add constraint fail_usage check (side <> 12)");
        assertThrows(DataIntegrityViolationException.class, () -> upload(KEY, ORIGINAL, input.toString()));
        assertCounts(0, 0);
        jdbc.execute("alter table cad_rule_usage drop constraint fail_usage");
        upload(KEY, ORIGINAL, input.toString());
        assertSnapshot(input);
    }

    private record Dwg(byte[] bytes) implements MultipartFile
    {
        Dwg(String content) { this(content.getBytes(StandardCharsets.US_ASCII)); }
        public String getName() { return "dwg"; }
        public String getOriginalFilename() { return "阀杆.dwg"; }
        public String getContentType() { return "application/octet-stream"; }
        public boolean isEmpty() { return bytes.length == 0; }
        public long getSize() { return bytes.length; }
        public byte[] getBytes() { return bytes; }
        public InputStream getInputStream() { return new ByteArrayInputStream(bytes); }
        public void transferTo(File destination) { throw new UnsupportedOperationException(); }
    }
}
