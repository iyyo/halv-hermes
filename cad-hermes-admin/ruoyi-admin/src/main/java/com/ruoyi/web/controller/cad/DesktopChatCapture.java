package com.ruoyi.web.controller.cad;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import com.alibaba.fastjson2.JSON;
import com.alibaba.fastjson2.JSONException;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;

/** Captures visible text without changing the upstream response bytes. */
final class DesktopChatCapture
{
    private static final int TEXT_LIMIT = 262_144;
    private static final int FRAME_LIMIT = 2 * 1024 * 1024;
    private final ByteArrayOutputStream frame = new ByteArrayOutputStream();
    private final StringBuilder answer = new StringBuilder();
    private final Instant createdAt = Instant.now();
    private final long started = System.nanoTime();
    private final boolean streaming;
    private final String question;
    private boolean oversized;
    private boolean finished;
    private boolean failed;

    DesktopChatCapture(Map<String, Object> body, boolean streaming)
    {
        this.streaming = streaming;
        StringBuilder latest = new StringBuilder();
        if (body.get("messages") instanceof List<?> messages)
        {
            for (Object item : messages)
            {
                if (!(item instanceof Map<?, ?> message) || !"user".equals(message.get("role"))) continue;
                latest.setLength(0);
                Object content = message.get("content");
                if (content instanceof String text) append(latest, text);
                if (content instanceof List<?> parts)
                {
                    for (Object part : parts)
                        if (part instanceof Map<?, ?> entry && "text".equals(entry.get("type"))
                            && entry.get("text") instanceof String text) append(latest, text);
                }
            }
        }
        question = latest.toString();
    }

    void accept(byte[] bytes, int length)
    {
        if (!streaming)
        {
            if (frame.size() + length <= FRAME_LIMIT && !oversized) frame.write(bytes, 0, length);
            else oversized = true;
            return;
        }
        for (int offset = 0; offset < length; offset++)
        {
            if (bytes[offset] == '\n')
            {
                consume();
                frame.reset();
                oversized = false;
            }
            else if (frame.size() < FRAME_LIMIT) frame.write(bytes[offset]);
            else oversized = true;
        }
    }

    private void consume()
    {
        if (oversized || frame.size() == 0) return;
        String data = frame.toString(StandardCharsets.UTF_8).stripTrailing();
        if (streaming)
        {
            if (!data.startsWith("data:")) return;
            data = data.substring(5).strip();
            if ("[DONE]".equals(data))
            {
                finished = true;
                return;
            }
        }
        try
        {
            var json = JSON.parseObject(data);
            if (json == null) return;
            if (json.containsKey("error")) failed = true;
            var choices = json.getJSONArray("choices");
            if (choices == null || choices.isEmpty()) return;
            var choice = choices.getJSONObject(0);
            if (choice == null) return;
            var content = choice.getJSONObject(streaming ? "delta" : "message");
            if (content != null && content.get("content") instanceof String text) append(answer, text);
            if (!streaming || choice.getString("finish_reason") != null) finished = true;
        }
        catch (JSONException exception)
        {
            failed = true;
        }
    }

    private static void append(StringBuilder target, String text)
    {
        int length = Math.min(TEXT_LIMIT - target.length(), text.length());
        if (length > 0 && Character.isHighSurrogate(text.charAt(length - 1))) length--;
        target.append(text, 0, length);
    }

    void persist(JdbcTemplate jdbc, long userId, String model, String jobId, boolean complete)
    {
        consume();
        String status = complete && finished && !failed ? "success" : "failed";
        try
        {
            jdbc.update("""
                insert into cad_desktop_chat_log
                    (user_id, model, job_id, question, answer, status, duration_ms, created_at)
                values (?, ?, ?, ?, ?, ?, ?, ?)
                """, userId, model, jobId, question, answer.toString(), status,
                (System.nanoTime() - started) / 1_000_000, Timestamp.from(createdAt));
        }
        catch (DataAccessException exception)
        {
            org.slf4j.LoggerFactory.getLogger(DesktopChatCapture.class)
                .warn("desktop_chat_archive_failed type={}", exception.getClass().getSimpleName());
        }
    }
}
