package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import jakarta.servlet.http.HttpServletRequest;

import com.alibaba.fastjson2.JSON;
import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import org.springframework.web.context.request.async.WebAsyncUtils;

/** Routes activated desktop chat requests through the server-held provider credential. */
@RestController
public class DesktopInferenceController
{
    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(DesktopInferenceController.class);
    private final HttpClient upstream = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final DesktopKeys keys;
    private final JdbcTemplate jdbc;
    private final URI endpoint;
    private final String apiKey;
    private final DesktopKeyEncryption encryption;

    public DesktopInferenceController(DesktopKeys keys, JdbcTemplate jdbc, DesktopKeyEncryption encryption,
        @Value("${cad.desktop.inference-url:}") String inferenceUrl,
        @Value("${cad.desktop.inference-api-key:}") String apiKey)
    {
        this.keys = keys;
        this.jdbc = jdbc;
        this.encryption = encryption;
        String configuredUrl = DesktopModelController.upstreamUrl(inferenceUrl);
        endpoint = configuredUrl == null ? null : URI.create(configuredUrl);
        this.apiKey = apiKey;
    }

    @Anonymous
    @PostMapping(path = {"/cad/desktop/v1/chat/completions", "/cad/desktop/v1/responses"}, consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<StreamingResponseBody> chat(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestHeader(value = "X-Cad-Job-Id", required = false) String jobId,
        @RequestBody Map<String, Object> body, HttpServletRequest servletRequest) throws InterruptedException
    {
        // The servlet default expires even while model tokens are still arriving.
        WebAsyncUtils.getAsyncManager(servletRequest).getAsyncWebRequest().setTimeout(Duration.ofMinutes(15).toMillis());
        Long userId = keys.authorizedUser(key, device);
        if (userId == null)
        {
            return failure(401, "桌面授权无效");
        }
        if (jobId != null && !jobId.matches(DrawingJobController.JOB_ID)) return failure(400, "无效的绘图任务标识");
        if (jobId == null && (!(body.get("model") instanceof String requestedModel) || requestedModel.length() > 120))
        {
            return failure(400, "请选择有效模型");
        }
        org.springframework.jdbc.core.RowMapper<ModelRoute> route = (row, index) ->
            new ModelRoute(row.getString("upstream_model"), row.getString("upstream_url"), row.getBytes("upstream_key"));
        var models = jobId == null ? jdbc.query(
            "select upstream_model, upstream_url, upstream_key from cad_desktop_model where model_key = ? and enabled = true", route, body.get("model"))
            : jdbc.query("select upstream_model, upstream_url, upstream_key from cad_drawing_job where job_id = ? and device_fingerprint = ?",
                route, jobId, device);
        if (models.isEmpty())
        {
            return failure(404, "模型不存在或已停用");
        }
        ModelRoute model = models.get(0);
        URI modelEndpoint = modelEndpoint(model);
        String modelApiKey = modelApiKey(model);
        if (modelEndpoint == null || modelApiKey.isBlank())
        {
            return failure(503, "管理服务尚未配置上游模型服务");
        }

        boolean responses = DesktopModelController.responsesEndpoint(modelEndpoint.toString());
        if (responses != servletRequest.getRequestURI().endsWith("/responses"))
            return failure(409, "模型协议已变更，请同步桌面模型配置后重试");
        body.put("model", model.name());
        body.remove("max_tokens");
        body.remove("max_completion_tokens");
        body.remove("max_output_tokens");
        if (responses)
        {
            body.put("store", false);
        }
        boolean streaming = Boolean.TRUE.equals(body.get("stream"));
        MediaType replyType = streaming ? MediaType.TEXT_EVENT_STREAM : MediaType.APPLICATION_JSON;
        HttpRequest request = upstreamRequest(modelEndpoint, modelApiKey, replyType, body, Duration.ofMinutes(2));
        String requestId = org.slf4j.MDC.get("requestId");
        long started = System.nanoTime();
        LOG.info("inference_start streaming={} upstreamHost={} jobId={}", streaming, modelEndpoint.getHost(), jobId);
        try
        {
            HttpResponse<InputStream> response = upstream.send(request, HttpResponse.BodyHandlers.ofInputStream());
            LOG.info("inference_headers status={} durationMs={}", response.statusCode(), (System.nanoTime() - started) / 1_000_000);
            if (response.statusCode() != 200)
            {
                LOG.warn("inference_upstream_rejected status={}", response.statusCode());
                response.body().close();
                int status = response.statusCode() == 429 ? 429 : 502;
                return failure(status, "上游模型服务拒绝请求");
            }
            String contentType = response.headers().firstValue("Content-Type").orElse("");
            String mediaType = contentType.split(";", 2)[0].strip().toLowerCase(Locale.ROOT);
            if (!replyType.toString().equals(mediaType))
            {
                LOG.warn("inference_invalid_content_type");
                response.body().close();
                return failure(502, "上游模型服务返回了无法识别的回复格式");
            }
            StreamingResponseBody stream = output -> {
                long bytes = 0;
                try (InputStream input = response.body())
                {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = input.read(buffer)) != -1)
                    {
                        if (bytes == 0) LOG.info("inference_first_chunk requestId={} durationMs={}", requestId,
                            (System.nanoTime() - started) / 1_000_000);
                        output.write(buffer, 0, count);
                        output.flush();
                        bytes += count;
                    }
                    LOG.info("inference_complete requestId={} bytes={} durationMs={}", requestId, bytes, (System.nanoTime() - started) / 1_000_000);
                }
                catch (IOException exception)
                {
                    LOG.warn("inference_stream_failed requestId={} bytes={} durationMs={} type={}", requestId, bytes,
                        (System.nanoTime() - started) / 1_000_000, exception.getClass().getName());
                    logFailureFrames(exception);
                    throw exception;
                }
            };
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .contentType(replyType).body(stream);
        }
        catch (IOException exception)
        {
            LOG.warn("inference_connection_failed type={} durationMs={}", exception.getClass().getName(), (System.nanoTime() - started) / 1_000_000);
            logFailureFrames(exception);
            return failure(502, "无法连接上游模型服务");
        }
        catch (InterruptedException exception)
        {
            LOG.warn("inference_interrupted durationMs={}", (System.nanoTime() - started) / 1_000_000);
            Thread.currentThread().interrupt();
            throw exception;
        }
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @PostMapping("/cad/manage/models/{id}/test")
    public AjaxResult testModel(@PathVariable long id) throws InterruptedException
    {
        var models = jdbc.query("select upstream_model, upstream_url, upstream_key from cad_desktop_model where id = ?",
            (row, index) -> new ModelRoute(row.getString(1), row.getString(2), row.getBytes(3)), id);
        if (models.isEmpty()) return AjaxResult.error("模型不存在");
        ModelRoute model = models.get(0);
        URI url = modelEndpoint(model);
        String key = modelApiKey(model);
        if (url == null || key.isBlank()) return AjaxResult.error("请先配置上游地址和 API 密钥");

        boolean responses = DesktopModelController.responsesEndpoint(url.toString());
        var body = responses
            ? Map.<String, Object>of("model", model.name(), "stream", true, "store", false,
                "input", java.util.List.of(Map.of("role", "user", "content",
                    java.util.List.of(Map.of("type", "input_text", "text", "Reply with OK.")))))
            : Map.<String, Object>of("model", model.name(), "stream", false,
                "messages", java.util.List.of(Map.of("role", "user", "content", "Reply with OK.")));
        try
        {
            HttpRequest request = upstreamRequest(url, key, responses ? MediaType.TEXT_EVENT_STREAM : MediaType.APPLICATION_JSON,
                body, Duration.ofSeconds(15));
            HttpResponse<InputStream> response = upstream.send(request, HttpResponse.BodyHandlers.ofInputStream());
            LOG.info("model_test_headers modelId={} status={}", id, response.statusCode());
            try (InputStream input = response.body())
            {
                if (response.statusCode() != 200) return AjaxResult.error("上游返回 HTTP " + response.statusCode());
                String type = response.headers().firstValue("Content-Type").orElse("").split(";", 2)[0].strip();
                if (responses)
                {
                    if (!MediaType.TEXT_EVENT_STREAM_VALUE.equalsIgnoreCase(type))
                        return AjaxResult.error("上游没有返回 Responses 事件流");
                    return DesktopModelStreamTest.validate(input);
                }
                if (!MediaType.APPLICATION_JSON_VALUE.equalsIgnoreCase(type))
                    return AjaxResult.error("上游没有返回 JSON 聊天响应");
                byte[] data = input.readNBytes(65537);
                if (data.length > 65536) return AjaxResult.error("上游测试响应过大");
                var json = JSON.parseObject(data);
                var output = json == null ? null : json.getJSONArray(responses ? "output" : "choices");
                if (output == null || output.isEmpty() || (responses && !"completed".equals(json.getString("status"))))
                    return AjaxResult.error("上游没有返回聊天结果");
                LOG.info("model_test_success modelId={}", id);
                return AjaxResult.success("模型接口连通");
            }
        }
        catch (IOException exception)
        {
            LOG.warn("model_test_connection_failed modelId={} type={}", id, exception.getClass().getName());
            logFailureFrames(exception);
            return AjaxResult.error("连接上游失败或超时");
        }
        catch (com.alibaba.fastjson2.JSONException exception)
        {
            LOG.warn("model_test_invalid_json modelId={}", id);
            return AjaxResult.error("上游返回了无效的 JSON");
        }
    }

    private URI modelEndpoint(ModelRoute model)
    {
        return model.url() == null ? endpoint : URI.create(model.url());
    }

    private static void logFailureFrames(Throwable error)
    {
        // Provider exception messages can embed signed URLs or credentials.
        for (int depth = 0; error != null && depth < 5; depth++, error = error.getCause())
            LOG.warn("upstream_exception type={} frames={}", error.getClass().getName(),
                java.util.Arrays.toString(error.getStackTrace()));
    }

    private String modelApiKey(ModelRoute model)
    {
        return model.url() == null ? apiKey
            : model.key() == null ? "" : encryption.decrypt(model.key(), "model:" + model.url());
    }

    private static HttpRequest upstreamRequest(URI url, String key, MediaType replyType, Map<String, Object> body, Duration timeout)
    {
        return HttpRequest.newBuilder(url).timeout(timeout)
            .header("Authorization", "Bearer " + key)
            .header("Content-Type", MediaType.APPLICATION_JSON_VALUE)
            .header("Accept", replyType.toString())
            .header("X-Request-Id", java.util.Objects.toString(org.slf4j.MDC.get("requestId"), java.util.UUID.randomUUID().toString()))
            .POST(HttpRequest.BodyPublishers.ofString(JSON.toJSONString(body))).build();
    }

    private ResponseEntity<StreamingResponseBody> failure(int status, String message)
    {
        byte[] json = JSON.toJSONBytes(Map.of("error", Map.of("message", message)));
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
            .body(output -> output.write(json));
    }

    private record ModelRoute(String name, String url, byte[] key) { }
}
