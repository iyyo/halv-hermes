package com.ruoyi.web.controller.cad;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;

class DrawingToolInvocationsTest
{
    private static final String DEVICE = "a".repeat(64);
    private static final String OTHER = "b".repeat(64);
    private static final String KEY = "cad_" + "c".repeat(43);
    private static final String JOB = UUID.randomUUID().toString();
    private static final String UNCONFIGURED = UUID.randomUUID().toString();
    private static final String SECOND_JOB = UUID.randomUUID().toString();
    private static final String CALL = UUID.randomUUID().toString();
    private final JsonMapper json = new JsonMapper();
    private final AtomicInteger executions = new AtomicInteger();
    private JdbcTemplate jdbc;
    private DrawingJobController controller;
    private volatile boolean failExecution;
    private volatile boolean confirmed;
    private DrawingToolInvocations invocations;
    private volatile CountDownLatch entered;
    private final CountDownLatch release = new CountDownLatch(1);

    @BeforeEach
    void setUp() throws Exception
    {
        var dataSource = new JdbcDataSource();
        dataSource.setURL("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1");
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("create table cad_desktop_key (key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
        jdbc.execute("create table cad_drawing_job (job_id varchar(36) primary key, device_fingerprint varchar(64), profile_revision int)");
        jdbc.execute("create table cad_drawing_profile_tool (profile_id varchar(64), profile_revision int, tool_id bigint, tool_version int)");
        jdbc.execute("create table cad_drawing_tool_revocation (tool_id bigint primary key)");
        jdbc.execute("create table cad_drawing_tool_reconciliation (job_id varchar(36), invocation_id varchar(36), dispatch_id varchar(36), operator_id bigint, evidence varchar(128), conclusion varchar(32), reconciled_at timestamp, primary key (job_id, invocation_id))");
        jdbc.execute("""
            create table cad_drawing_tool_invocation (job_id varchar(36), invocation_id varchar(36), tool_id bigint,
            tool_version int, argument_hash varchar(64), state varchar(16), result_json varchar(4096),
            primary key (job_id, invocation_id))
            """);
        var digest = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(KEY.getBytes(StandardCharsets.UTF_8)));
        jdbc.update("insert into cad_desktop_key values (?, ?, false, null), (?, ?, false, null)", digest, DEVICE, digest, OTHER);
        jdbc.update("insert into cad_drawing_job values (?, ?, 1), (?, ?, 2)", JOB, DEVICE, UNCONFIGURED, DEVICE);
        jdbc.update("insert into cad_drawing_job values (?, ?, 1)", SECOND_JOB, OTHER);
        jdbc.execute("create table cad_drawing_tool_version (tool_id bigint, tool_version int, endpoint varchar(2048), credential_ref varchar(128))");
        jdbc.update("insert into cad_drawing_tool_version values (1, 2, 'https://test.invalid', null)");
        jdbc.update("insert into cad_drawing_profile_tool values ('default', 1, 1, 2), ('default', 2, 1, 3)");
        var keys = new DesktopKeys(jdbc, null);
        var tools = new DrawingTools(new org.springframework.core.env.StandardEnvironment(), json) {
            @Override JsonNode execute(Connector connector, String dispatchId, String args) throws Exception
            {
                executions.incrementAndGet();
                if (entered != null)
                {
                    entered.countDown();
                    if (!release.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("Test execution was not released");
                }
                if (failExecution) throw new IllegalStateException("Connector outcome lost");
                return json.createObjectNode().put("approved", true);
            }

            @Override TerminalReceipt terminalReceipt(Connector connector, String dispatchId)
            {
                return confirmed ? new TerminalReceipt("fixture-terminal", json.createObjectNode().put("approved", false)) : null;
            }
        };
        invocations = new DrawingToolInvocations(jdbc, new TransactionTemplate(new DataSourceTransactionManager(dataSource)), keys, tools, json);
        controller = new DrawingJobController(keys, jdbc, invocations);
    }

    @Test
    void lateReplyCannotOverwriteVerifiedResult() throws Exception
    {
        entered = new CountDownLatch(1);
        var executor = Executors.newSingleThreadExecutor();
        try
        {
            var delayed = executor.submit(() -> invoke(KEY, DEVICE, JOB, CALL, 200));
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            assertEquals(409, invocations.reconcile(JOB, 1, CALL, 20).status());
            confirmed = true;
            assertEquals(200, invocations.reconcile(JOB, 1, CALL, 20).status());
            release.countDown();
            assertEquals(409, delayed.get(5, TimeUnit.SECONDS));
            assertEquals("{\"approved\":false}", jdbc.queryForObject("select result_json from cad_drawing_tool_invocation where job_id = ? and invocation_id = ?", String.class, JOB, CALL));
        }
        finally { release.countDown(); executor.shutdownNow(); }
    }

    @Test
    void authorizesByJobDevicePublishedVersionAndRevocation()
    {
        assertEquals(401, invoke("bad", DEVICE, JOB, CALL, 200));
        assertEquals(404, invoke(KEY, OTHER, JOB, CALL, 200));
        assertEquals(404, invoke(KEY, DEVICE, UUID.randomUUID().toString(), CALL, 200));
        assertEquals(409, invoke(KEY, DEVICE, UNCONFIGURED, CALL, 200));
        assertEquals(200, invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(200, invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(409, invoke(KEY, DEVICE, JOB, CALL, 201));
        assertEquals(200, invoke(KEY, OTHER, SECOND_JOB, CALL, 200));
        assertEquals(200, controller.revokeTool(1).getStatusCode().value());
        assertEquals(403, invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(403, invoke(KEY, DEVICE, JOB, UUID.randomUUID().toString(), 200));
        assertEquals(2, executions.get());
    }

    @Test
    void concurrentRequestsObserveTheCommittedClaim() throws Exception
    {
        entered = new CountDownLatch(1);
        var executor = Executors.newSingleThreadExecutor();
        try
        {
            var first = executor.submit(() -> invoke(KEY, DEVICE, JOB, CALL, 200));
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            assertEquals(409, invoke(KEY, DEVICE, JOB, CALL, 200));
            assertEquals(409, invoke(KEY, DEVICE, JOB, UUID.randomUUID().toString(), 200));
            release.countDown();
            assertEquals(200, first.get(5, TimeUnit.SECONDS));
            assertEquals(200, invoke(KEY, DEVICE, JOB, CALL, 200));
            assertEquals(1, executions.get());
        }
        finally { release.countDown(); executor.shutdownNow(); }
    }

    @Test
    void connectorFailureBlocksReplayAndFreshIds()
    {
        failExecution = true;
        assertEquals(409, invoke(KEY, DEVICE, JOB, CALL, 200));
        failExecution = false;
        assertEquals("unknown", state());
        assertEquals(409, invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(409, invoke(KEY, DEVICE, JOB, UUID.randomUUID().toString(), 200));
        assertEquals(1, executions.get());
    }

    @Test
    void revocationWhileExecutingWithholdsTheResultAndPreventsFurtherDispatch() throws Exception
    {
        entered = new CountDownLatch(1);
        var executor = Executors.newSingleThreadExecutor();
        try
        {
            var first = executor.submit(() -> invoke(KEY, DEVICE, JOB, CALL, 200));
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            assertEquals(200, controller.revokeTool(1).getStatusCode().value());
            release.countDown();
            assertEquals(403, first.get(5, TimeUnit.SECONDS));
            assertEquals(403, invoke(KEY, DEVICE, JOB, CALL, 200));
            assertEquals(1, executions.get());
        }
        finally { release.countDown(); executor.shutdownNow(); }
    }

    @Test
    void retriesFailedClaimAndRetainsUncertainExecutionAfterFailedResultWrite()
    {
        jdbc.execute("alter table cad_drawing_tool_invocation add constraint reject_claim check (state <> 'running')");
        assertThrows(DataAccessException.class, () -> invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(0, executions.get());
        jdbc.execute("alter table cad_drawing_tool_invocation drop constraint reject_claim");
        jdbc.execute("alter table cad_drawing_tool_invocation add constraint reject_result check (state <> 'completed')");
        assertThrows(DataAccessException.class, () -> invoke(KEY, DEVICE, JOB, CALL, 200));
        jdbc.execute("alter table cad_drawing_tool_invocation drop constraint reject_result");
        assertEquals("running", state());
        assertEquals(409, invoke(KEY, DEVICE, JOB, CALL, 200));
        assertEquals(409, invoke(KEY, DEVICE, JOB, UUID.randomUUID().toString(), 200));
        assertEquals(1, executions.get());
    }

    private String state()
    {
        return jdbc.queryForObject("select state from cad_drawing_tool_invocation where job_id = ? and invocation_id = ?", String.class, JOB, CALL);
    }

    private int invoke(String key, String device, String job, String call, int outer)
    {
        var args = json.createObjectNode().put("outerDiameter", outer).put("boreDiameter", 100)
            .put("holeDiameter", 18).put("pitchDiameter", 150).put("holeCount", 4);
        return controller.invoke(key, device, job, 1, new DrawingJobController.Invocation(call, args)).getStatusCode().value();
    }
}
