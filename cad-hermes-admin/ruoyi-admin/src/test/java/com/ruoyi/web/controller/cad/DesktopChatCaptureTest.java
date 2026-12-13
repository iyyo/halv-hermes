package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.junit.jupiter.api.Assertions.*;

class DesktopChatCaptureTest
{
    private final JdbcTemplate jdbc;

    DesktopChatCaptureTest()
    {
        var source = new JdbcDataSource();
        source.setURL("jdbc:h2:mem:" + UUID.randomUUID() + ";DB_CLOSE_DELAY=-1");
        jdbc = new JdbcTemplate(source);
        jdbc.execute("""
            create table cad_desktop_chat_log (
                user_id bigint, model varchar(200), job_id varchar(36), question clob, answer clob,
                status varchar(20), duration_ms bigint, created_at timestamp
            )
            """);
    }

    @Test
    void capturesVisibleStreamTextAcrossUtf8ChunkBoundaries()
    {
        var capture = new DesktopChatCapture(Map.of("messages", List.of(
            Map.of("role", "system", "content", "hidden"),
            Map.of("role", "user", "content", "previous"),
            Map.of("role", "user", "content", List.of(Map.of("type", "text", "text", "当前问题"))))), true);
        byte[] stream = """
            data: {"choices":[{"delta":{"reasoning_content":"hidden","content":"回答"}}]}

            data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}

            data: [DONE]
            """.getBytes(StandardCharsets.UTF_8);
        for (int index = 0; index < stream.length; index++)
            capture.accept(Arrays.copyOfRange(stream, index, index + 1), 1);
        capture.persist(jdbc, 7, "model", null, true);
        assertEquals("当前问题", jdbc.queryForObject("select question from cad_desktop_chat_log", String.class));
        assertEquals("回答完成", jdbc.queryForObject("select answer from cad_desktop_chat_log", String.class));
        assertEquals("success", jdbc.queryForObject("select status from cad_desktop_chat_log", String.class));
    }

    @Test
    void marksTruncatedStreamFailedAndKeepsPartialText()
    {
        var capture = new DesktopChatCapture(Map.of(), true);
        byte[] stream = "data: {\"choices\":[{\"delta\":{\"content\":\"部分回答\"}}]}\n".getBytes(StandardCharsets.UTF_8);
        capture.accept(stream, stream.length);
        capture.persist(jdbc, 7, "model", null, true);
        assertEquals("部分回答", jdbc.queryForObject("select answer from cad_desktop_chat_log", String.class));
        assertEquals("failed", jdbc.queryForObject("select status from cad_desktop_chat_log", String.class));
    }

    @Test
    void capturesNonStreamingAnswer()
    {
        var capture = new DesktopChatCapture(Map.of(), false);
        byte[] reply = "{\"choices\":[{\"message\":{\"content\":\"完整回答\"}}]}".getBytes(StandardCharsets.UTF_8);
        capture.accept(reply, reply.length);
        capture.persist(jdbc, 7, "model", null, true);
        assertEquals("完整回答", jdbc.queryForObject("select answer from cad_desktop_chat_log", String.class));
        assertEquals("success", jdbc.queryForObject("select status from cad_desktop_chat_log", String.class));
    }
}
