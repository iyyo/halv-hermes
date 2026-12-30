package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.model.LoginUser;
import com.ruoyi.web.controller.cad.DrawingQualityService.Metric;
import com.ruoyi.web.controller.cad.DrawingQualityService.Result;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.*;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingQualityTest
{
    private static final String DEVICE = "device";
    private static final String VERSION = "flange-end-view/1";
    private static final String DAY = "2025-02-28";
    private final JsonMapper json = new JsonMapper();
    private final String first = uuid();
    private final String child = uuid();
    private JdbcTemplate jdbc;
    private DrawingQualityService quality;
    private DrawingFeedbackService feedback;

    private static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(first, DEVICE);
        DrawingRepairOptionsTest.archive(jdbc, first, child);
        jdbc.update("update cad_feedback_member set valid_from='2025-01-01'");
        jdbc.update("update cad_desktop_drawing_archive set created_at='2025-02-28 00:00:00'");
        feedback = new DrawingFeedbackService(jdbc, json);
        var transactions = new TransactionInterceptor();
        transactions.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        transactions.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingQualityService(jdbc, json));
        proxy.addAdvice(transactions);
        quality = (DrawingQualityService) proxy.getProxy();
    }

    @AfterEach
    void close()
    {
        SecurityContextHolder.clearContext();
        if (jdbc != null) jdbc.execute("shutdown");
    }

    private String archive(long user, String version, String time)
    {
        String id = uuid();
        jdbc.update("insert into cad_desktop_drawing_archive values (?,?,?,?)", id, user, DEVICE, time);
        String manifest = jdbc.queryForObject("select manifest_json from cad_drawing_inspection_archive where job_id=?",
            String.class, first);
        String sheet = manifest.replace(first, id).replace(json.writeValueAsString(VERSION), json.writeValueAsString(version));
        DrawingInspectionArchive.parse(id, sheet).insert(jdbc, id);
        return id;
    }

    private Result query(Metric metric)
    {
        return quality.query(2L, DAY, DAY, null, metric, 1, 20);
    }

    private void rate(String id, String rating)
    {
        feedback.rate(1, DEVICE, id, new DrawingRatingHistory.Request(uuid(), rating));
    }

    private String ticket(String id)
    {
        var request = new Create(uuid(), id, Category.孔位, null, "私有反馈文本");
        String ticket = feedback.create(1, DEVICE, request).id();
        assertEquals(ticket, feedback.create(1, DEVICE, request).id());
        return ticket;
    }

    private static Change action(int revision, Action action)
    {
        return new Change(uuid(), revision, action, "私有处理意见");
    }

    private static void status(int expected, Executable request)
    {
        assertEquals(expected, assertThrows(ResponseStatusException.class, request).getStatusCode().value());
    }

    @Test
    void includesUnratedFirstAndUsesOnlyTheLatestEventEvenAfterTheArchivePeriod()
    {
        rate(child, "PASS");
        assertEquals(new Result(List.of(VERSION), 1, 0, 0, 0, 0, List.of(), 0), query(null));
        var initial = query(Metric.FIRST);
        assertEquals(1, initial.total());
        assertEquals(first, initial.rows().get(0).drawingId());
        assertNull(initial.rows().get(0).rating());
        var pass = new DrawingRatingHistory.Request(uuid(), "PASS");
        feedback.rate(1, DEVICE, first, pass);
        feedback.rate(1, DEVICE, first, pass);
        assertEquals(1, query(Metric.PASSED).total());
        rate(first, "ISSUE");
        feedback.rate(1, DEVICE, first, pass);
        assertEquals("ISSUE", query(Metric.RATED).rows().get(0).rating());
        assertEquals(0, query(Metric.PASSED).total());
        rate(first, "WITHDRAW");
        assertNull(query(Metric.FIRST).rows().get(0).rating());
        assertEquals(0, query(Metric.RATED).total());
        assertTrue(query(Metric.RATED).rows().isEmpty());
    }

    @Test
    void countsEachTicketOnceIncludingRevisionsAndStopsCountingReopenedOrClosedAsResolved()
    {
        String id = ticket(first);
        String closed = ticket(first);
        ticket(child);
        rate(first, "PASS");
        feedback.change(2, id, action(1, Action.CLAIM), true);
        feedback.change(2, id, action(2, Action.SUBMIT), true);
        assertEquals(0, query(null).resolved());
        feedback.change(4, id, action(3, Action.ACCEPT), true);
        feedback.change(2, closed, action(1, Action.CLAIM), true);
        feedback.change(2, closed, action(2, Action.CLOSE), true);
        assertEquals(new Result(List.of(VERSION), 1, 1, 1, 3, 1, List.of(), 0), query(null));
        for (Metric metric : Metric.values())
        {
            var data = query(metric);
            assertEquals(metric == Metric.FEEDBACK ? 3 : 1, data.total());
            assertEquals(data.total(), data.rows().size());
        }
        var resolved = query(Metric.RESOLVED).rows().get(0);
        assertEquals(id, resolved.ticketId());
        assertEquals("RESOLVED", resolved.state());
        assertEquals(LocalDateTime.parse(DAY + "T00:00:00"), resolved.createdAt());
        feedback.desktopChange(1, DEVICE, first, id, action(4, Action.REOPEN));
        assertEquals(0, query(Metric.RESOLVED).total());
        assertEquals(3, query(Metric.FEEDBACK).total());
    }

    @Test
    void pagesTiedTicketsByIdAndFiltersOnTheRevisionVersionWithoutReadingAttachments()
    {
        String version = "企标/\"甲\"-2";
        var sheet = json.readTree(jdbc.queryForObject(
            "select manifest_json from cad_drawing_inspection_archive where job_id=?", String.class, child));
        var design = (tools.jackson.databind.node.ObjectNode) sheet.at("/items/0/design");
        design.put("ruleVersion", version);
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=? where job_id=?", sheet.toString(), child);
        ticket(first);
        var ids = List.of(ticket(child), ticket(child), ticket(child)).stream().sorted().toList();
        jdbc.update("update cad_drawing_feedback set attachment_name='失效.png',attachment_data=null where drawing_id=?", child);
        var page = quality.query(2L, DAY, DAY, version, Metric.FEEDBACK, 1, 2);
        assertEquals(0, page.first());
        assertEquals(3, page.feedback());
        assertEquals(3, page.total());
        assertEquals(ids.get(2), page.rows().get(0).ticketId());
        assertEquals(ids.get(1), page.rows().get(1).ticketId());
        var next = quality.query(2L, DAY, DAY, version, Metric.FEEDBACK, 2, 2);
        assertEquals(1, next.rows().size());
        assertEquals(ids.get(0), next.rows().get(0).ticketId());
        assertEquals(version, next.rows().get(0).ruleVersion());
        assertEquals(child, next.rows().get(0).drawingId());
        assertEquals(4, query(null).feedback());
    }

    @Test
    void filtersExactVersionsAndBothArchiveDayBoundariesBeforePaging()
    {
        String other = archive(1, "Flange-end-view/1", "2025-02-28 23:59:59.999");
        archive(1, "早", "2025-02-27 23:59:59.999");
        archive(1, "晚", "2025-03-01 00:00:00");
        rate(other, "PASS");
        var data = quality.query(2L, DAY, DAY, VERSION, Metric.FIRST, 1, 20);
        assertEquals(List.of("Flange-end-view/1", VERSION), data.versions());
        assertEquals(1, data.first());
        assertEquals(0, data.passed());
        assertEquals(first, data.rows().get(0).drawingId());
        assertEquals(other, quality.query(2L, DAY, DAY, null, Metric.FIRST, 1, 1).rows().get(0).drawingId());
        var page = quality.query(2L, DAY, DAY, null, Metric.FIRST, 2, 1);
        assertEquals(2, page.total());
        assertEquals(first, page.rows().get(0).drawingId());
        assertTrue(quality.query(2L, DAY, DAY, null, Metric.FIRST, Integer.MAX_VALUE, 100).rows().isEmpty());
        assertEquals(3, quality.query(2L, DAY, null, null, null, 1, 20).first());
        assertEquals(3, quality.query(2L, null, DAY, null, null, 1, 20).first());
        assertEquals(4, quality.query(2L, null, null, null, null, 1, 20).first());
        assertEquals(0, quality.query(2L, DAY, DAY, "unknown", Metric.FIRST, 1, 20).total());
    }

    @Test
    void keepsLongArchivedVersionsSelectableWithTheirOriginalWhitespace()
    {
        String version = "A".repeat(512) + "\u00a0";
        String id = archive(1, version, DAY);
        assertTrue(query(null).versions().contains(version));
        var page = quality.query(2L, DAY, DAY, version, Metric.FIRST, 1, 20);
        assertEquals(1, page.total());
        assertEquals(id, page.rows().get(0).drawingId());
        status(400, () -> quality.query(2L, DAY, DAY, "A".repeat(513), Metric.FIRST, 1, 20));
    }

    @Test
    void isolatesMembershipPeriodsAccountsTenantsAndDevices()
    {
        archive(3, "另一企业", DAY);
        archive(5, "已禁用", DAY);
        ticket(first);
        rate(first, "PASS");
        jdbc.update("update cad_drawing_rating_event set device_fingerprint='wrong'");
        assertEquals(new Result(List.of(VERSION), 1, 0, 0, 1, 0, List.of(), 0), query(null));
        jdbc.update("update cad_drawing_rating_event set device_fingerprint=?,tenant_id=11", DEVICE);
        jdbc.update("update cad_drawing_feedback set tenant_id=11");
        assertEquals(0, query(null).rated());
        assertEquals(0, query(null).feedback());
        jdbc.update("update cad_feedback_member set tenant_id=11,valid_from='2025-03-01' where user_id=1");
        assertTrue(query(null).versions().isEmpty());
        var foreign = quality.query(3L, null, null, null, Metric.FIRST, 1, 20);
        assertEquals(List.of("另一企业"), foreign.versions());
        assertEquals(1, foreign.total());
        assertEquals(0, foreign.feedback());
        jdbc.update("update sys_user set del_flag='2' where user_id=3");
        status(403, () -> quality.query(3L, null, null, null, null, 1, 20));
        status(403, () -> quality.query(1L, null, null, null, null, 1, 20));
        status(403, () -> quality.query(5L, null, null, null, null, 1, 20));
    }

    @Test
    void requiresFamilyIdentityAndNoParentAndSkipsMissingOrUnusableManifests()
    {
        jdbc.update("delete from cad_drawing_revision where job_id=?", child);
        var sheet = json.readValue(jdbc.queryForObject(
            "select manifest_json from cad_drawing_inspection_archive where job_id=?", String.class, child),
            tools.jackson.databind.node.ObjectNode.class);
        sheet.remove("parentId");
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=? where job_id=?", sheet.toString(), child);
        jdbc.update("insert into cad_drawing_revision values (?,?)", first, uuid());
        assertEquals(0, query(null).first());
        jdbc.update("delete from cad_drawing_inspection_archive where job_id=?", first);
        jdbc.update("update cad_drawing_inspection_archive set manifest_json='{' where job_id=?", child);
        assertEquals(new Result(List.of(), 0, 0, 0, 0, 0, List.of(), 0), query(null));
    }

    @Test
    void controllerReturnsOnlyThePublicFieldsWithAnExplicitNullRating()
    {
        var login = new LoginUser(2L, 10L, null, Set.of("cad:feedback:manage"));
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(login, null));
        var controller = new DrawingQualityController(quality);
        String id = ticket(first);
        var result = controller.quality(null, null, null, Metric.FEEDBACK, 1, 20);
        assertEquals(200, result.get("code"));
        var row = json.valueToTree(result).at("/data/rows/0");
        assertEquals(Set.of("drawingId", "ruleVersion", "rating", "createdAt", "ticketId", "state"), row.propertyNames());
        assertTrue(row.get("rating").isNull());
        assertEquals(id, row.get("ticketId").stringValue());
        assertEquals("NEW", row.get("state").stringValue());
        assertFalse(result.toString().contains("私有反馈文本"));
    }

    @Test
    void rejectsInvalidDatesAndUnboundedPages()
    {
        status(400, () -> quality.query(2L, "2025-02-29", null, null, null, 1, 20));
        status(400, () -> quality.query(2L, "2025-03-01", DAY, null, null, 1, 20));
        status(400, () -> quality.query(2L, null, null, null, null, 0, 20));
        status(400, () -> quality.query(2L, null, null, null, Metric.FIRST, 1, 101));
    }
}
