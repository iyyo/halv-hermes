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

import com.alibaba.fastjson2.JSON;
import com.ruoyi.common.annotation.Anonymous;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** Routes activated desktop chat requests through the server-held provider credential. */
@RestController
public class DesktopInferenceController
{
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
    @PostMapping(path = "/cad/desktop/v1/chat/completions", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<StreamingResponseBody> chat(@RequestHeader(value = "X-Cad-Desktop-Key", required = false) String key,
        @RequestHeader(value = "X-Cad-Desktop-Device", required = false) String device,
        @RequestHeader(value = "X-Cad-Job-Id", required = false) String jobId,
        @RequestBody Map<String, Object> body) throws InterruptedException
    {
        if (!keys.accepts(key, device))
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
        URI modelEndpoint = model.url() == null ? endpoint : URI.create(model.url());
        String modelApiKey = model.url() == null ? apiKey
            : model.key() == null ? "" : encryption.decrypt(model.key(), "model:" + model.url());
        if (modelEndpoint == null || modelApiKey.isBlank())
        {
            return failure(503, "管理服务尚未配置上游模型服务");
        }

        body.put("model", model.name());
        boolean streaming = Boolean.TRUE.equals(body.get("stream"));
        MediaType replyType = streaming ? MediaType.TEXT_EVENT_STREAM : MediaType.APPLICATION_JSON;
        HttpRequest request = HttpRequest.newBuilder(modelEndpoint)
            .timeout(Duration.ofMinutes(2))
            .header("Authorization", "Bearer " + modelApiKey)
            .header("Content-Type", MediaType.APPLICATION_JSON_VALUE)
            .header("Accept", replyType.toString())
            .POST(HttpRequest.BodyPublishers.ofString(JSON.toJSONString(body))).build();
        try
        {
            HttpResponse<InputStream> response = upstream.send(request, HttpResponse.BodyHandlers.ofInputStream());
            if (response.statusCode() != 200)
            {
                response.body().close();
                int status = response.statusCode() == 429 ? 429 : 502;
                return failure(status, "上游模型服务拒绝请求");
            }
            String contentType = response.headers().firstValue("Content-Type").orElse("");
            String mediaType = contentType.split(";", 2)[0].strip().toLowerCase(Locale.ROOT);
            if (!replyType.toString().equals(mediaType))
            {
                response.body().close();
                return failure(502, "上游模型服务返回了无法识别的回复格式");
            }
            StreamingResponseBody stream = output -> {
                try (InputStream input = response.body())
                {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = input.read(buffer)) != -1)
                    {
                        output.write(buffer, 0, count);
                        output.flush();
                    }
                }
            };
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                .contentType(replyType).body(stream);
        }
        catch (IOException exception)
        {
            return failure(502, "无法连接上游模型服务");
        }
    }

    private ResponseEntity<StreamingResponseBody> failure(int status, String message)
    {
        byte[] json = JSON.toJSONBytes(Map.of("error", Map.of("message", message)));
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
            .body(output -> output.write(json));
    }

    private record ModelRoute(String name, String url, byte[] key) { }
}
