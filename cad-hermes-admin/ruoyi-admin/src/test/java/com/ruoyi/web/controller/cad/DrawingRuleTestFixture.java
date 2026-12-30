package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.function.Executable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.core.io.FileSystemResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;
import static com.ruoyi.web.controller.cad.DrawingFeedbackService.*;
import static org.junit.jupiter.api.Assertions.*;

/** @author wwj */
abstract class DrawingRuleTestFixture
{
    static final String SERIES = "阀杆-A";
    static final String OPERATION = "精铣";
    static final String LOCATION = "工艺卡第 3 页，左端方头";
    private static final String DEVICE = "a".repeat(64);
    private final JsonMapper json = new JsonMapper();
    final String drawing = uuid();
    JdbcTemplate jdbc;
    private DrawingFeedbackService feedback;
    DrawingRuleService rules;

    @BeforeEach
    void prepareRules() throws Exception
    {
        jdbc = DrawingFeedbackTest.feedbackDatabase(drawing, DEVICE);
        var schema = new ResourceDatabasePopulator();
        schema.setSqlScriptEncoding("UTF-8");
        for (String name : List.of("rule_source", "drawing_rule", "rule_usage")) {
            schema.addScript(new FileSystemResource("../sql/cad_hermes_" + name + ".sql"));
        }
        schema.execute(jdbc.getDataSource());
        feedback = new DrawingFeedbackService(jdbc, json);
        var transactions = new TransactionInterceptor();
        transactions.setTransactionManager(new DataSourceTransactionManager(jdbc.getDataSource()));
        transactions.setTransactionAttributeSource(new AnnotationTransactionAttributeSource());
        var proxy = new ProxyFactory(new DrawingRuleService(jdbc, json, feedback));
        proxy.addAdvice(transactions);
        rules = (DrawingRuleService) proxy.getProxy();
    }

    @AfterEach
    void closeDatabase()
    {
        if (jdbc != null) jdbc.execute("shutdown");
    }

    static String uuid()
    {
        return UUID.randomUUID().toString();
    }

    static String id(JsonNode item)
    {
        String id = item.path("id").stringValue();
        assertNotNull(id);
        assertEquals(UUID.fromString(id).toString(), id);
        return id;
    }

    String openTicket()
    {
        return feedback.create(1, DEVICE, new Create(uuid(), drawing, Category.企标, null, "复核阀杆方头对边尺寸")).id();
    }

    void transition(long user, String ticket, int revision, Action action)
    {
        feedback.change(user, ticket, new Change(uuid(), revision, action, "已核对原图与工艺卡"), true);
    }

    String resolvedTicket()
    {
        String ticket = openTicket();
        transition(2, ticket, 1, Action.CLAIM);
        transition(2, ticket, 2, Action.SUBMIT);
        transition(4, ticket, 3, Action.ACCEPT);
        return ticket;
    }

    String source(String status)
    {
        String id = uuid();
        byte[] content = ("%PDF-1.4\n% " + status + "\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        jdbc.update("""
            insert into cad_rule_source(id, tenant_id, author_id, file_name, kind, series, edition,
                source_status, source_location, sha256, original_data)
            values (?, 10, 2, 'S02.pdf', 'STANDARD', ?, 'A', ?, ?, ?, ?)
            """, id, SERIES, status, LOCATION, SkillPackages.sha256(content), content);
        return id;
    }

    ObjectNode scope()
    {
        return json.createObjectNode().put("series", SERIES).put("operation", OPERATION).put("end", "left");
    }

    void recordUsage(JsonNode release)
    {
        jdbc.update("""
            insert into cad_rule_usage(job_id, tenant_id, series, operation_name, end_side, release_id, version, side)
            values (?, 10, ?, ?, 'left', ?, ?, ?),
                   (?, 11, ?, ?, 'left', null, 0, 12),
                   (?, 10, ?, ?, 'right', null, 0, 12),
                   (?, 10, ?, '粗铣', 'left', null, 0, 12),
                   (?, 10, '阀杆-B', ?, 'left', null, 0, 12)
            """, drawing, SERIES, OPERATION, id(release), release.path("version").asInt(), release.path("side").decimalValue(),
            uuid(), SERIES, OPERATION, uuid(), SERIES, OPERATION, uuid(), SERIES, uuid(), OPERATION);
    }

    ObjectNode proposal(String ticket, double side, int base)
    {
        return scope().put("requestId", uuid()).put("side", side).putNull("sourceId").put("feedbackId", ticket)
            .put("location", LOCATION).put("excerpt", "方头对边 " + side + " mm").put("validFrom", "2020-01-01")
            .putNull("validUntil").put("exceptions", "合同或原图另有要求时待复核").put("example", "S02")
            .put("regression", "S02 左端方头回读").put("passed", true).put("baseVersion", base).putNull("supersedes");
    }

    ObjectNode review(boolean approve)
    {
        return json.createObjectNode().put("requestId", uuid()).put("approve", approve)
            .put("note", approve ? "已核对样图与回归结果" : "与原图不一致");
    }

    ObjectNode publication(String candidateId, int base)
    {
        return json.createObjectNode().put("requestId", uuid()).put("candidateId", candidateId)
            .put("baseVersion", base).putNull("rollbackTo").put("note", "按审核快照发布");
    }

    ObjectNode rollback(JsonNode current, int target)
    {
        return publication(current.path("candidateId").stringValue(), current.path("version").asInt())
            .put("rollbackTo", target).put("note", "恢复至版本 " + target);
    }

    String approved(ObjectNode input)
    {
        String candidate = id(rules.create(2, input));
        assertEquals("APPROVED", rules.review(4, candidate, review(true)).path("state").stringValue());
        return candidate;
    }

    JsonNode publish(double side, int base)
    {
        String candidate = approved(proposal(resolvedTicket(), side, base));
        return rules.release(2, publication(candidate, base));
    }

    JsonNode current(long user)
    {
        return rules.current(user, SERIES, OPERATION, "left").path("current");
    }

    JsonNode resolve(long user, ObjectNode scope)
    {
        return rules.resolve(user, scope.put("requestId", uuid())).path("rule");
    }

    static void expectStatus(int status, Executable action)
    {
        var error = assertThrows(ResponseStatusException.class, action);
        assertEquals(status, error.getStatusCode().value(), error::getMessage);
    }

    int rollbackStatus(JsonNode release, int target)
    {
        try {
            rules.release(2, rollback(release, target));
            return 200;
        } catch (ResponseStatusException error) {
            return error.getStatusCode().value();
        }
    }

    static <T> List<T> race(Supplier<T> first, Supplier<T> second) throws Exception
    {
        var start = new CyclicBarrier(2);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var results = List.of(first, second).stream().map(call -> pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return call.get();
            })).toList();
            return List.of(results.get(0).get(10, TimeUnit.SECONDS), results.get(1).get(10, TimeUnit.SECONDS));
        } finally {
            pool.shutdownNow();
        }
    }
}
