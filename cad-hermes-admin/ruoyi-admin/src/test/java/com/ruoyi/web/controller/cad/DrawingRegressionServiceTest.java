package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.model.LoginUser;
import com.ruoyi.web.controller.cad.DrawingRegressionService.Approval;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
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
class DrawingRegressionServiceTest
{
    private final JsonMapper json = new JsonMapper();
    private final String job = uuid();
    private final String child = uuid();
    private String ticket;
    private JdbcTemplate jdbc;
    private DrawingRegressionService cases;
    private DrawingFeedbackService feedback;

    @BeforeEach
    void setup() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(job, "device");
        DrawingRegressionArchiveTest.archive(jdbc, job, child);
        var tx = new TransactionInterceptor();
        tx.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingRegressionService(jdbc, json));
        proxy.addAdvice(tx);
        cases = (DrawingRegressionService) proxy.getProxy();
        feedback = new DrawingFeedbackService(jdbc, json);
        ticket = feedback.create(1, "device", new Create(uuid(), job, Category.孔位, "hole-1-of-4", "保密的原图说明")).id();
        feedback.change(2, ticket, new Change(uuid(), 1, Action.CLAIM, "认领"), true);
    }

    private static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    @AfterEach
    void close()
    {
        if (jdbc != null) jdbc.execute("shutdown");
    }

    private static void status(int expected, Executable action)
    {
        var error = assertThrows(ResponseStatusException.class, action);
        assertEquals(expected, error.getStatusCode().value());
    }

    private Approval resolve(int version)
    {
        var input = new Change(uuid(), version, Action.SUBMIT, "已修复", child, "保密的验证结果");
        feedback.change(2, ticket, input, true);
        feedback.change(4, ticket, new Change(uuid(), version + 1, Action.ACCEPT, "核对通过"), true);
        var preview = cases.preview(4, ticket);
        assertEquals("READY", preview.phase(), preview::reason);
        return new Approval(preview.revision(), preview.digest(), true);
    }

    @Test
    void requiresExplicitApprovalAndBindsItToTheCurrentPayload()
    {
        assertEquals("UNAVAILABLE", cases.preview(2, ticket).phase());
        var consent = resolve(2);
        status(400, () -> cases.approve(4, ticket, new Approval(4, consent.digest(), false)));
        status(409, () -> cases.approve(4, ticket, new Approval(4, "a".repeat(64), true)));
        status(409, () -> cases.approve(4, ticket, new Approval(3, consent.digest(), true)));
        status(409, () -> cases.load(2, ticket, 4));
        assertEquals(0, cases.list(2, 1, 20).total());
        assertEquals("ACTIVE", cases.approve(4, ticket, consent).phase());
        var entry = cases.list(2, 1, 1).rows().get(0);
        assertTrue(entry.active());
        assertEquals(cases.load(2, ticket, 4), entry.sample());
        String payload = jdbc.queryForObject("select sample_json from cad_feedback_regression", String.class);
        for (String forbidden : List.of("保密", job, child, ticket, "device", "handle", "attachment", "description"))
            assertFalse(payload.contains(forbidden));
        assertTrue(cases.list(2, 2, 1).rows().isEmpty());
        status(400, () -> cases.list(2, 0, 1));
        status(400, () -> cases.list(2, 1, 101));
    }

    @Test
    void serializesConcurrentApprovalAndInvalidatesTheOldAcceptanceAfterReopen() throws Exception
    {
        var input = resolve(2);
        var start = new CountDownLatch(1);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var requests = List.of(2, 4).stream().map(actor -> pool.submit(() -> {
                start.await();
                return cases.approve(actor, ticket, input);
            })).toList();
            start.countDown();
            for (var request : requests) assertEquals("ACTIVE", request.get(10, TimeUnit.SECONDS).phase());
        } finally {
            pool.shutdownNow();
        }
        assertEquals(1, cases.list(4, 1, 10).total());
        feedback.desktopChange(1, "device", job, ticket, new Change(uuid(), 4, Action.REOPEN, "补充要求"));
        status(409, () -> cases.approve(4, ticket, input));
        status(409, () -> cases.load(2, ticket, 4));
        var next = resolve(5);
        assertNotEquals(input.digest(), next.digest());
        status(409, () -> cases.approve(2, ticket, new Approval(7, input.digest(), true)));
        cases.approve(4, ticket, next);
        var history = cases.list(2, 1, 20);
        assertEquals(2, history.total());
        assertEquals(7, history.rows().get(0).revision());
        assertTrue(history.rows().get(0).active());
        assertFalse(history.rows().get(1).active());
        assertNull(history.rows().get(1).sample());
        status(409, () -> cases.load(4, ticket, 4));
    }

    @Test
    void checksManagementMembershipAndArchiveOwnershipOnEveryAccess()
    {
        var input = resolve(2);
        status(403, () -> cases.approve(1, ticket, input));
        status(403, () -> cases.preview(5, ticket));
        status(404, () -> cases.approve(3, ticket, input));
        cases.approve(4, ticket, input);
        status(404, () -> cases.load(3, ticket, 4));
        assertEquals(0, cases.list(3, 1, 20).total());
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint='changed' where id=?", child);
        assertSuspended();
        jdbc.update("update cad_desktop_drawing_archive set device_fingerprint='device' where id=?", child);
        assertEquals("ACTIVE", cases.preview(2, ticket).phase());
        jdbc.update("update cad_feedback_member set tenant_id=11 where user_id=1");
        assertSuspended();
        jdbc.update("update cad_feedback_member set tenant_id=10,valid_from=dateadd(day,1,current_timestamp) where user_id=1");
        assertSuspended();
    }

    private void assertSuspended()
    {
        status(409, () -> cases.load(4, ticket, 4));
        assertEquals("UNAVAILABLE", cases.preview(4, ticket).phase());
        var row = cases.list(4, 1, 20).rows().get(0);
        assertFalse(row.active());
        assertNull(row.sample());
    }

    @Test
    void bindsPreviewAndListToBothOriginalArchiveContents()
    {
        var original = resolve(2);
        jdbc.update("update cad_drawing_inspection_archive set manifest_json=concat(manifest_json,' ') where job_id=?", job);
        status(409, () -> cases.approve(4, ticket, original));
        var next = cases.preview(4, ticket);
        assertNotEquals(original.digest(), next.digest());
        cases.approve(4, ticket, new Approval(4, next.digest(), true));
        assertTrue(cases.list(4, 1, 20).rows().get(0).active());
        jdbc.update("update cad_drawing_inspection_archive set manifest_json='{}' where job_id=?", child);
        assertSuspended();
    }

    @Test
    void refusesToReuseAnEarlierRepairForAnExplanationOnly()
    {
        feedback.change(2, ticket, new Change(uuid(), 2, Action.SUBMIT, "修订", child, "结果"), true);
        feedback.change(4, ticket, new Change(uuid(), 3, Action.RETURN, "退回"), true);
        feedback.change(2, ticket, new Change(uuid(), 4, Action.SUBMIT, "仅说明"), true);
        feedback.change(4, ticket, new Change(uuid(), 5, Action.ACCEPT, "已确认"), true);
        assertEquals("UNAVAILABLE", cases.preview(4, ticket).phase());
        assertEquals(0, cases.list(4, 1, 20).total());
    }

    @Test
    void checksRequestTypesAndReturnsOnlyTheSanitizedSampleFromTheDownload()
    {
        var input = resolve(2);
        var auth = new LoginUser(4L, 10L, null, Set.of("cad:feedback:manage"));
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(auth, null));
        try {
            var controller = new DrawingRegressionController(cases);
            var request = json.createObjectNode().put("revision", 4).put("digest", input.digest()).put("confirmDefect", "true");
            status(400, () -> controller.approve(ticket, request));
            request.put("confirmDefect", true).put("tenantId", 11);
            status(400, () -> controller.approve(ticket, request));
            request.remove("tenantId");
            assertEquals(200, controller.approve(ticket, request).get("code"));
            var download = controller.download(ticket, 4);
            assertEquals(cases.preview(4, ticket).sample(), download.get("data"));
            assertFalse(json.writeValueAsString(download).contains(ticket));
            jdbc.update("update cad_feedback_regression set sample_json='{}'");
            assertSuspended();
        } finally {
            SecurityContextHolder.clearContext();
        }
    }
}
