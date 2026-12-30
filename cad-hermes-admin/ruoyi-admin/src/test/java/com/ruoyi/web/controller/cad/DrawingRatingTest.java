package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.web.controller.cad.DrawingFeedbackService.Create;
import com.ruoyi.web.controller.cad.DrawingRatingHistory.Request;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
class DrawingRatingTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String KEY = "cad_" + "t".repeat(43);
    private final JsonMapper json = new JsonMapper();
    private final String drawing = UUID.randomUUID().toString();
    private JdbcTemplate jdbc;
    private DrawingFeedbackService service;
    private DrawingFeedbackController controller;

    @BeforeEach
    void prepare() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(drawing, DEVICE);
        jdbc.execute("""
            create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64),
              revoked boolean, expires_at timestamp)
            """);
        jdbc.update("insert into cad_desktop_key values (1,?,?,false,null)", DesktopKeys.digest(KEY), DEVICE);
        var transactions = new TransactionInterceptor();
        transactions.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        transactions.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingFeedbackService(jdbc, json));
        proxy.addAdvice(transactions);
        service = (DrawingFeedbackService) proxy.getProxy();
        controller = new DrawingFeedbackController(new DesktopKeys(jdbc, null), service);
    }

    private Request request(String rating)
    {
        return new Request(UUID.randomUUID().toString(), rating);
    }

    private Create feedback(String requestId, String rating)
    {
        return json.readValue("""
            {"requestId":"%s","drawingId":"%s","category":"孔位","description":"孔位偏移",
             "featureId":"hole-0-of-1","expected":"正 X 轴","rating":%s,
             "region":{"viewId":"end-view","page":1,"x":0,"y":0.1,"width":0.2,"height":0.4}}
            """.formatted(requestId, drawing, json.writeValueAsString(rating)), Create.class);
    }

    private void assertRating(AjaxResult response, String expected)
    {
        var body = json.readTree(json.writeValueAsString(response));
        assertEquals(200, body.path("code").asInt());
        var data = body.path("data");
        assertEquals(drawing, data.path("drawingId").asText());
        if (expected == null) assertTrue(data.path("rating").isNull());
        else assertEquals(expected, data.path("rating").asText());
    }

    private void assertStatus(int status, Executable action)
    {
        assertEquals(status, assertThrows(ResponseStatusException.class, action).getStatusCode().value());
    }

    private List<String> history()
    {
        return jdbc.queryForList("""
            select rating from cad_drawing_rating_event
            where tenant_id=10 and user_id=1 and drawing_id=? and device_fingerprint=? order by event_id
            """, String.class, drawing, DEVICE);
    }

    @Test
    void recordsEveryChangeAndReturnsCurrentRatingOnReplay()
    {
        assertRating(controller.rating(KEY, DEVICE, drawing), null);
        var pass = json.readValue("""
            {"requestId":"%s","rating":"PASS"}
            """.formatted(UUID.randomUUID()), Request.class);
        assertRating(controller.rate(KEY, DEVICE, drawing, pass), "PASS");
        assertRating(controller.rating(KEY, DEVICE, drawing), "PASS");
        var issue = request("ISSUE");
        assertRating(controller.rate(KEY, DEVICE, drawing, issue), "ISSUE");
        assertRating(controller.rate(KEY, DEVICE, drawing, pass), "ISSUE");
        var withdraw = request("WITHDRAW");
        assertRating(controller.rate(KEY, DEVICE, drawing, withdraw), null);
        assertRating(controller.rate(KEY, DEVICE, drawing, withdraw), null);
        assertRating(controller.rate(KEY, DEVICE, drawing, issue), null);
        assertRating(controller.rating(KEY, DEVICE, drawing), null);
        assertEquals(List.of("PASS", "ISSUE", "WITHDRAW"), history());
        assertEquals(0, service.list(2, null, 1, 10).total());
    }

    @Test
    void keepsTheOriginalTicketRatingWithoutReapplyingIt()
    {
        var request = request("ISSUE");
        var input = feedback(request.requestId(), "ISSUE");
        var receipt = json.readTree(json.writeValueAsString(controller.create(KEY, DEVICE, input))).path("data");
        assertEquals("ISSUE", receipt.path("rating").asText());
        assertEquals("正 X 轴", receipt.path("expected").asText());
        assertEquals(0.4, receipt.path("region").path("height").asDouble());
        String id = receipt.path("id").asText();
        assertEquals(id, jdbc.queryForObject("select ticket_id from cad_drawing_rating_event", String.class));
        assertRating(controller.rating(KEY, DEVICE, drawing), "ISSUE");
        assertStatus(409, () -> controller.rate(KEY, DEVICE, drawing, request));
        controller.rate(KEY, DEVICE, drawing, request("PASS"));
        assertEquals(id, service.create(1, DEVICE, input).id());
        assertRating(controller.rating(KEY, DEVICE, drawing), "PASS");
        controller.rate(KEY, DEVICE, drawing, request("WITHDRAW"));
        assertEquals("ISSUE", service.create(1, DEVICE, input).rating());
        assertEquals("ISSUE", service.detail(2, id, true).ticket().rating());
        assertRating(controller.rating(KEY, DEVICE, drawing), null);
        assertStatus(409, () -> service.create(1, DEVICE, feedback(input.requestId(), null)));
        assertEquals(1, service.list(2, null, 1, 10).total());
        assertEquals(List.of("ISSUE", "PASS", "WITHDRAW"), history());
    }

    @Test
    void rollsBackTheTicketWhenItsRatingConflicts()
    {
        var pass = request("PASS");
        controller.rate(KEY, DEVICE, drawing, pass);
        assertStatus(409, () -> controller.create(KEY, DEVICE, feedback(pass.requestId(), "ISSUE")));
        assertEquals(0, service.list(2, null, 1, 10).total());
        var suggestion = feedback(UUID.randomUUID().toString(), null);
        assertNull(service.create(1, DEVICE, suggestion).rating());
        assertStatus(409, () -> service.create(1, DEVICE, feedback(suggestion.requestId(), "ISSUE")));
        assertRating(controller.rating(KEY, DEVICE, drawing), "PASS");
        assertEquals(List.of("PASS"), history());
    }

    @Test
    void rejectsInvalidActionsAndConflictingRequestIds()
    {
        for (String invalid : new String[] { null, "", "pass", "UNKNOWN" })
            assertStatus(400, () -> controller.rate(KEY, DEVICE, drawing, request(invalid)));
        for (String invalid : List.of("PASS", "WITHDRAW", "issue"))
            assertStatus(400, () -> controller.create(KEY, DEVICE, feedback(UUID.randomUUID().toString(), invalid)));
        assertStatus(400, () -> controller.rate(KEY, DEVICE, drawing, new Request("bad-id", "PASS")));
        assertStatus(400, () -> controller.rating(KEY, DEVICE, "bad-id"));
        assertTrue(history().isEmpty());
        var pass = request("PASS");
        controller.rate(KEY, DEVICE, drawing, pass);
        assertStatus(409, () -> controller.rate(KEY, DEVICE, drawing, new Request(pass.requestId(), "ISSUE")));
        String next = UUID.randomUUID().toString();
        jdbc.update("insert into cad_desktop_drawing_archive values (?,1,?,current_timestamp(3))", next, DEVICE);
        assertStatus(409, () -> controller.rate(KEY, DEVICE, next, pass));
        assertNull(service.rating(1, DEVICE, next).rating());
        assertEquals(List.of("PASS"), history());
    }

    @Test
    void enforcesCredentialMembershipAndArchiveScopeOnReadsAndRetries()
    {
        var issue = request("ISSUE");
        controller.rate(KEY, DEVICE, drawing, issue);
        assertStatus(401, () -> controller.rating(null, DEVICE, drawing));
        assertStatus(401, () -> controller.rate(KEY, "b".repeat(64), drawing, issue));
        assertStatus(404, () -> service.rating(1, "other", drawing));
        assertStatus(404, () -> service.rate(1, "other", drawing, issue));
        for (long user : List.of(2L, 3L)) {
            assertStatus(404, () -> service.rating(user, DEVICE, drawing));
            assertStatus(404, () -> service.rate(user, DEVICE, drawing, issue));
        }
        assertStatus(403, () -> service.rating(5, DEVICE, drawing));
        assertStatus(403, () -> service.rate(6, DEVICE, drawing, issue));
        jdbc.update("update cad_desktop_drawing_archive set created_at='2000-01-01' where id=?", drawing);
        assertStatus(404, () -> controller.rating(KEY, DEVICE, drawing));
        assertStatus(404, () -> controller.rate(KEY, DEVICE, drawing, issue));
        jdbc.update("update cad_desktop_key set revoked=true");
        assertStatus(401, () -> controller.rate(KEY, DEVICE, drawing, issue));
        assertEquals(List.of("ISSUE"), history());
    }

    @Test
    void concurrentRetriesAppendOnlyOneEvent() throws Exception
    {
        var issue = request("ISSUE");
        Callable<String> submit = () -> service.rate(1, DEVICE, drawing, issue).rating();
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(submit);
            var second = pool.submit(submit);
            assertEquals("ISSUE", first.get(10, TimeUnit.SECONDS));
            assertEquals("ISSUE", second.get(10, TimeUnit.SECONDS));
            assertEquals(List.of("ISSUE"), history());
        } finally {
            pool.shutdownNow();
        }
    }
}
