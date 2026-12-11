package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.entity.SysRole;
import com.ruoyi.common.core.domain.entity.SysUser;
import com.ruoyi.common.core.domain.model.LoginUser;
import com.ruoyi.common.core.redis.RedisCache;
import com.ruoyi.framework.config.SecurityConfig;
import com.ruoyi.framework.config.properties.PermitAllUrlProperties;
import com.ruoyi.framework.security.filter.JwtAuthenticationTokenFilter;
import com.ruoyi.framework.security.handle.AuthenticationEntryPointImpl;
import com.ruoyi.framework.security.handle.LogoutSuccessHandlerImpl;
import com.ruoyi.framework.web.exception.GlobalExceptionHandler;
import com.ruoyi.framework.web.service.PermissionService;
import com.ruoyi.framework.web.service.TokenService;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.web.filter.CorsFilter;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.assertEquals;

class DrawingToolHttpTest
{
    private static final String JOB = "11111111-1111-1111-1111-111111111111";
    private static final String CALL = "22222222-2222-2222-2222-222222222222";
    private static final String DEVICE = "a".repeat(64);
    private static final String KEY = "cad_" + "q".repeat(43);
    private static final String INVOKE = "/cad/desktop/drawing-jobs/" + JOB + "/tools/1/invoke";
    private static final String REVOKE = "/cad/manage/drawing-tools/1/revoke";
    private static final String PUBLISH = "/cad/manage/drawing-profiles/default/publish";
    private static final String BIND = "/cad/desktop/drawing-jobs";
    private static final String DIMENSIONS = "{\"boreDiameter\":100.0,\"outerDiameter\":200,\"holeDiameter\":18,\"pitchDiameter\":150,\"holeCount\":4}";
    private static final String LEGACY_CANONICAL = "{\"outerDiameter\":2E+2,\"boreDiameter\":1E+2,\"holeDiameter\":18,\"pitchDiameter\":1.5E+2,\"holeCount\":4}";

    @Test
    void servesDrawingRequestsThroughBootMvcAndSecurity() throws Exception
    {
        String database = UUID.randomUUID().toString();
        String secondJob = UUID.randomUUID().toString();
        String uncertainId = UUID.randomUUID().toString();
        try (var context = start(database, true))
        {
            var json = context.getBean(JsonMapper.class);
            var jdbc = context.getBean(JdbcTemplate.class);
            var connector = context.getBean(ReviewStub.class);
            var http = HttpClient.newHttpClient();
            String origin = "http://127.0.0.1:" + ((WebServerApplicationContext) context).getWebServer().getPort();
            String body = invocation(CALL, DIMENSIONS);

            assertEquals("cad_tool_unauthorized", check(http, json, origin, INVOKE, body, null, null, 401, 401).path("msg").asText());
            check(http, json, origin, INVOKE, body, "invalid", null, 401, 401);
            assertEquals("cad_drawing_invalid_request", check(http, json, origin, INVOKE, "{", KEY, null, 400, 400).path("msg").asText());
            check(http, json, origin, INVOKE, invocation("bad-id", DIMENSIONS), KEY, null, 400, 400);
            check(http, json, origin, INVOKE, invocation(CALL, "null"), KEY, null, 400, 400);
            check(http, json, origin, INVOKE, invocation(CALL, "[]"), KEY, null, 400, 400);
            check(http, json, origin, INVOKE, invocation(CALL, "{}"), KEY, null, 400, 400);
            assertEquals(0, connector.calls.get());

            var result = check(http, json, origin, INVOKE, body, KEY, null, 200, 200);
            assertEquals(true, result.path("data").path("approved").asBoolean());
            check(http, json, origin, INVOKE, invocation(CALL, DIMENSIONS.replace(":200", ":201")), KEY, null, 409, 409);
            assertEquals(digest(LEGACY_CANONICAL), jdbc.queryForObject(
                "select argument_hash from cad_drawing_tool_invocation where invocation_id = ?", String.class, CALL));
            var legacyId = UUID.randomUUID().toString();
            jdbc.update("insert into cad_drawing_tool_invocation values (?, ?, 1, 2, ?, 'completed', ?)",
                JOB, legacyId, digest(LEGACY_CANONICAL), "{\"approved\":false}");
            var historical = check(http, json, origin, INVOKE, invocation(legacyId, DIMENSIONS), KEY, null, 200, 200);
            assertEquals(false, historical.path("data").path("approved").asBoolean());
            assertEquals(1, connector.calls.get());

            check(http, json, origin, PUBLISH, publication(1, 99), null, "admin", 400, 500);
            check(http, json, origin, PUBLISH, publication(1, 4), null, "admin", 400, 500);
            check(http, json, origin, PUBLISH, publication(1, 3), null, "admin", 200, 200);
            var binding = check(http, json, origin, BIND, binding(secondJob), KEY, null, 200, 200).path("data");
            assertEquals(3, binding.path("toolVersions").path("1").asInt());
            var oldBinding = check(http, json, origin, BIND, binding(JOB), KEY, null, 200, 200).path("data");
            assertEquals(2, oldBinding.path("toolVersions").path("1").asInt());
            assertEquals(false, binding.toString().contains("fixture"));
            check(http, json, origin, INVOKE, invocation(UUID.randomUUID().toString(), DIMENSIONS), KEY, null, 200, 200);
            assertEquals("https://review.invalid", connector.last.endpoint().toString());
            check(http, json, origin, INVOKE.replace(JOB, secondJob), body, KEY, null, 200, 200);
            assertEquals("https://second.invalid", connector.last.endpoint().toString());
            assertEquals("fixture-token", connector.last.secret());
            check(http, json, origin, PUBLISH, publication(2, 2), null, "admin", 200, 200);
            String rollbackJob = UUID.randomUUID().toString();
            assertEquals(2, check(http, json, origin, BIND, binding(rollbackJob), KEY, null, 200, 200)
                .path("data").path("toolVersions").path("1").asInt());
            check(http, json, origin, INVOKE.replace(JOB, rollbackJob), body, KEY, null, 200, 200);
            assertEquals("https://review.invalid", connector.last.endpoint().toString());
            String legacyJob = UUID.randomUUID().toString();
            jdbc.update("insert into cad_drawing_job (job_id, device_fingerprint, profile_revision) values (?, ?, 9)", legacyJob, DEVICE);
            jdbc.update("insert into cad_drawing_profile_tool values ('default', 9, 1, 1)");
            String legacyPath = INVOKE.replace(JOB, legacyJob);
            jdbc.update("insert into cad_drawing_tool_invocation values (?, ?, 1, 1, ?, 'completed', ?)",
                legacyJob, legacyId, digest(LEGACY_CANONICAL), "{\"approved\":false}");
            check(http, json, origin, legacyPath, invocation(legacyId, DIMENSIONS), KEY, null, 200, 200);
            assertEquals("cad_tool_version_unavailable", check(http, json, origin, legacyPath, body, KEY, null, 409, 409).path("msg").asText());

            assertEquals(4, connector.calls.get());
            connector.fail = true;
            check(http, json, origin, INVOKE.replace(JOB, secondJob), invocation(uncertainId, DIMENSIONS), KEY, null, 409, 409);
        }
        try (var context = start(database, false))
        {
            var json = context.getBean(JsonMapper.class);
            var jdbc = context.getBean(JdbcTemplate.class);
            var connector = context.getBean(ReviewStub.class);
            var http = HttpClient.newHttpClient();
            String origin = "http://127.0.0.1:" + ((WebServerApplicationContext) context).getWebServer().getPort();
            String body = invocation(CALL, DIMENSIONS);
            String reconcile = "/cad/manage/drawing-jobs/" + secondJob + "/tools/1/invocations/" + uncertainId + "/reconcile";
            check(http, json, origin, INVOKE.replace(JOB, secondJob), body, KEY, null, 200, 200);
            assertEquals(0, connector.calls.get());
            check(http, json, origin, reconcile, "", null, "common", 403, 403);
            check(http, json, origin, reconcile, "", null, "admin", 409, 409);
            check(http, json, origin, INVOKE.replace(JOB, secondJob), invocation(UUID.randomUUID().toString(), DIMENSIONS), KEY, null, 409, 409);
            connector.confirm = true;
            jdbc.execute("alter table cad_drawing_tool_reconciliation add constraint reject_audit check (operator_id is null)");
            check(http, json, origin, reconcile, "", null, "admin", 200, 500);
            assertEquals("unknown", jdbc.queryForObject("select state from cad_drawing_tool_invocation where invocation_id = ?", String.class, uncertainId));
            jdbc.execute("alter table cad_drawing_tool_reconciliation drop constraint reject_audit");
            var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
            try
            {
                var first = pool.submit(() -> check(http, json, origin, reconcile, "", null, "admin", 200, 200));
                var duplicate = pool.submit(() -> check(http, json, origin, reconcile, "", null, "admin", 200, 200));
                first.get(15, java.util.concurrent.TimeUnit.SECONDS);
                duplicate.get(15, java.util.concurrent.TimeUnit.SECONDS);
            }
            finally { pool.shutdownNow(); }
            check(http, json, origin, reconcile, "", null, "admin", 200, 200);
            assertEquals(1, jdbc.queryForObject("select count(*) from cad_drawing_tool_reconciliation where operator_id = 20 and evidence = 'fixture-receipt' and conclusion = 'completed' and reconciled_at is not null", Integer.class));
            assertEquals(false, check(http, json, origin, INVOKE.replace(JOB, secondJob), invocation(uncertainId, DIMENSIONS), KEY, null, 200, 200).path("data").path("approved").asBoolean());
            assertEquals(0, connector.calls.get());
            check(http, json, origin, INVOKE.replace(JOB, secondJob), invocation(UUID.randomUUID().toString(), DIMENSIONS), KEY, null, 200, 200);
            assertEquals("https://second.invalid", connector.last.endpoint().toString());
            check(http, json, origin, REVOKE, "", null, null, 200, 401);
            assertEquals("cad_drawing_forbidden", check(http, json, origin, REVOKE, "", null, "common", 403, 403).path("msg").asText());
            assertEquals(0, jdbc.queryForObject("select count(*) from cad_drawing_tool_revocation", Integer.class));
            check(http, json, origin, REVOKE, "", null, "admin", 200, 200);
            check(http, json, origin, INVOKE, body, KEY, null, 403, 403);
            check(http, json, origin, INVOKE.replace(JOB, secondJob), body, KEY, null, 403, 403);
            check(http, json, origin, reconcile, "", null, "admin", 403, 403);
            assertEquals(1, connector.calls.get());
        }
    }

    private static org.springframework.context.ConfigurableApplicationContext start(String database, boolean initialize)
    {
        return new SpringApplication(Config.class).run("--spring.config.location=optional:classpath:/cad-tool-http-test.yml",
            "--server.address=127.0.0.1", "--server.port=0", "--spring.devtools.restart.enabled=false",
            "--token.header=Authorization", "--token.secret=" + UUID.randomUUID(), "--token.expireTime=30",
            "--cad.drawing.tool-credentials.fixture-v3=fixture-token", "--fixture.database=" + database,
            "--fixture.initialize=" + initialize);
    }

    private static String binding(String job)
    {
        return "{\"jobId\":\"" + job + "\",\"clientVersion\":\"1.2.3\",\"supportedProtocolVersions\":[1]}";
    }

    private static String publication(int revision, int version)
    {
        return """
            {"expectedRevision":%d,"defaultModelId":1,"skillId":"omnicad-drafting","skillVersion":"1.3.0",
             "minClientVersion":"1.0.0","toolIds":[1],"toolVersion":%d}
            """.formatted(revision, version);
    }

    private static String invocation(String id, String arguments)
    {
        return "{\"invocationId\":\"" + id + "\",\"arguments\":" + arguments + "}";
    }

    private static JsonNode check(HttpClient http, JsonMapper json, String origin, String path, String body,
        String key, String role, int status, int code) throws Exception
    {
        var request = HttpRequest.newBuilder(URI.create(origin + path)).header("Content-Type", "application/json")
            .timeout(java.time.Duration.ofSeconds(10)).POST(HttpRequest.BodyPublishers.ofString(body));
        if (key != null) request.header("X-Cad-Desktop-Key", key).header("X-Cad-Desktop-Device", DEVICE);
        if (role != null) request.header("X-Test-Role", role);
        var response = http.send(request.build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(status, response.statusCode(), path);
        var result = json.readTree(response.body());
        assertEquals(code, result.path("code").asInt(), path);
        return result;
    }

    private static String digest(String text) throws Exception
    {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
    }

    @Configuration(proxyBeanMethods = false)
    @EnableAutoConfiguration
    @Import({SecurityConfig.class, PermitAllUrlProperties.class, JwtAuthenticationTokenFilter.class,
        AuthenticationEntryPointImpl.class, LogoutSuccessHandlerImpl.class, DrawingJobController.class,
        DrawingTools.class, DrawingToolInvocations.class, DrawingProfileController.class, GlobalExceptionHandler.class})
    static class Config
    {
        @Bean JdbcDataSource dataSource(org.springframework.core.env.Environment env) throws Exception
        {
            var source = new JdbcDataSource();
            source.setURL("jdbc:h2:mem:" + env.getRequiredProperty("fixture.database") + ";MODE=MySQL;DB_CLOSE_DELAY=-1");
            if (!env.getRequiredProperty("fixture.initialize", Boolean.class)) return source;
            var jdbc = new JdbcTemplate(source);
            jdbc.execute("create table cad_desktop_key (key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
            jdbc.execute("""
                create table cad_drawing_job (job_id varchar(36) primary key, device_fingerprint varchar(64), profile_revision int,
                model_id bigint, upstream_model varchar(64), upstream_url varchar(64), upstream_key varchar(64),
                skill_id varchar(64), skill_version varchar(64), protocol_version int default 1)
                """);
            jdbc.execute("create table cad_drawing_profile_version (profile_id varchar(64), revision int, default_model_id bigint, skill_id varchar(64), skill_version varchar(64), min_client_version varchar(64), primary key (profile_id, revision))");
            jdbc.execute("create table cad_desktop_model (id bigint primary key, enabled boolean, upstream_model varchar(64), upstream_url varchar(64), upstream_key varchar(64))");
            jdbc.update("insert into cad_desktop_model values (1, true, 'model', null, null)");
            jdbc.update("insert into cad_drawing_profile_version values ('default', 1, 1, 'omnicad-drafting', '1.3.0', '1.0.0')");
            jdbc.execute("create table cad_drawing_profile_tool (profile_id varchar(64), profile_revision int, tool_id bigint, tool_version int)");
            jdbc.execute("create table cad_drawing_tool_revocation (tool_id bigint primary key)");
            jdbc.execute("create table cad_drawing_tool_reconciliation (job_id varchar(36), invocation_id varchar(36), dispatch_id varchar(36), operator_id bigint, evidence varchar(128), conclusion varchar(32), reconciled_at timestamp, primary key (job_id, invocation_id))");
            jdbc.execute("""
                create table cad_drawing_tool_invocation (job_id varchar(36), invocation_id varchar(36), tool_id bigint,
                tool_version int, argument_hash varchar(64), state varchar(16), result_json varchar(4096),
                primary key (job_id, invocation_id))
                """);
            jdbc.update("insert into cad_desktop_key values (?, ?, false, null)", digest(KEY), DEVICE);
            jdbc.update("insert into cad_drawing_job (job_id, device_fingerprint, profile_revision) values (?, ?, 1)", JOB, DEVICE);
            jdbc.execute("create table cad_drawing_tool_version (tool_id bigint, tool_version int, endpoint varchar(2048), credential_ref varchar(128))");
            jdbc.update("insert into cad_drawing_tool_version values (1, 2, 'https://review.invalid', null)");
            jdbc.update("insert into cad_drawing_tool_version values (1, 3, 'https://second.invalid', 'fixture-v3'), (1, 4, 'https://second.invalid', 'missing')");
            jdbc.update("insert into cad_drawing_profile_tool values ('default', 1, 1, 2)");
            return source;
        }

        @Bean DesktopKeys keys(JdbcTemplate jdbc) { return new DesktopKeys(jdbc, null); }
        @Bean @Primary ReviewStub reviewStub(org.springframework.core.env.Environment environment, JsonMapper json) { return new ReviewStub(environment, json); }
        @Bean(name = "ss") PermissionService permission() { return new PermissionService(); }
        @Bean RedisCache redisCache() { return new RedisCache(); }
        @Bean CorsFilter corsFilter() { return new CorsFilter(new UrlBasedCorsConfigurationSource()); }

        @Bean TokenService tokenService()
        {
            return new TokenService() {
                @Override public LoginUser getLoginUser(HttpServletRequest request)
                {
                    String role = request.getHeader("X-Test-Role");
                    if (role == null) return null;
                    var user = new SysUser();
                    user.setUserId(20L);
                    var entry = new SysRole();
                    entry.setRoleKey(role);
                    user.setRoles(List.of(entry));
                    return new LoginUser(20L, 1L, user, Set.of());
                }
                @Override public void verifyToken(LoginUser user) { }
            };
        }
    }

    static class ReviewStub extends DrawingTools
    {
        private final JsonMapper json;
        private final AtomicInteger calls = new AtomicInteger();
        private volatile Connector last;
        private volatile boolean fail;
        private volatile boolean confirm;

        ReviewStub(org.springframework.core.env.Environment environment, JsonMapper json)
        {
            super(environment, json);
            this.json = json;
        }

        @Override JsonNode execute(Connector connector, String dispatchId, String arguments)
        {
            last = connector;
            calls.incrementAndGet();
            if (fail) throw new IllegalStateException("Fixture lost reply");
            return json.createObjectNode().put("approved", true);
        }

        @Override TerminalReceipt terminalReceipt(Connector connector, String dispatchId)
        {
            return parseTerminalReceipt(json.createObjectNode().put("dispatchId", dispatchId).put("state", "completed")
                .put("executionStopped", confirm).put("receiptId", "fixture-receipt").put("approved", false), dispatchId);
        }
    }
}
