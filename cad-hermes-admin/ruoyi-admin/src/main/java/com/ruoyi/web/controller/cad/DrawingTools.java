package com.ruoyi.web.controller.cad;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.nio.ByteBuffer;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;

/** The server-provisioned connector for flange dimension review. */
@Component
public class DrawingTools
{
    static final long FLANGE_REVIEW = 1;
    private final Environment environment;
    private final JsonMapper json;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    public DrawingTools(Environment environment, JsonMapper json)
    {
        this.json = json;
        this.environment = environment;
    }

    Connector connector(int version, String url, String credentialRef)
    {
        URI endpoint = URI.create(url);
        if (!"https".equals(endpoint.getScheme()) || endpoint.getHost() == null || endpoint.getUserInfo() != null ||
            endpoint.getRawFragment() != null || endpoint.getRawQuery() != null)
            throw new IllegalArgumentException("Invalid flange review connector URL");
        String secret = null;
        if (credentialRef != null)
        {
            if (!credentialRef.matches("[a-z0-9][a-z0-9-]{0,127}")) throw new IllegalArgumentException("Invalid credential reference");
            secret = environment.getProperty("cad.drawing.tool-credentials." + credentialRef);
            if (secret == null || !secret.matches("[A-Za-z0-9._~+/=-]+")) throw new IllegalArgumentException("Unavailable connector credential");
        }
        return new Connector(version, endpoint, secret);
    }

    record Connector(int version, URI endpoint, String secret)
    {
        @Override public String toString() { return "Connector[version=" + version + "]"; }
    }

    String arguments(JsonNode value)
    {
        var canonical = json.createObjectNode();
        for (String field : new String[] {"outerDiameter", "boreDiameter", "holeDiameter", "pitchDiameter", "holeCount"})
        {
            var number = value.path(field);
            if (!number.isNumber() || !Double.isFinite(number.asDouble()) || number.asDouble() <= 0 ||
                (field.equals("holeCount") && (!number.isIntegralNumber() || !number.canConvertToInt() || number.asInt() > 1000)))
                throw new IllegalArgumentException("Invalid flange review dimensions");
            canonical.put(field, number.decimalValue().stripTrailingZeros());
        }
        if (!value.isObject() || value.size() != canonical.size()) throw new IllegalArgumentException("Unexpected tool arguments");
        return canonical.toString();
    }

    JsonNode execute(Connector connector, String dispatchId, String arguments) throws Exception
    {
        var result = exchange(connector, request(connector, dispatchId)
            .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(arguments)));
        if (result == null || !result.isObject() || result.size() != 1 || !result.path("approved").isBoolean())
            throw new IllegalStateException("Invalid connector response");
        return result;
    }

    TerminalReceipt terminalReceipt(Connector connector, String dispatchId) throws Exception
    {
        return parseTerminalReceipt(exchange(connector, request(connector, dispatchId).GET()), dispatchId);
    }

    TerminalReceipt parseTerminalReceipt(JsonNode result, String dispatchId)
    {
        if (result == null || !dispatchId.equals(result.path("dispatchId").asText()) ||
            !"completed".equals(result.path("state").asText()) || !result.path("executionStopped").isBoolean() ||
            !result.path("executionStopped").asBoolean() || !result.path("approved").isBoolean()) return null;
        String evidence = result.path("receiptId").asText();
        if (!result.path("receiptId").isString() || !evidence.matches("[A-Za-z0-9._:-]{1,128}")) return null;
        return new TerminalReceipt(evidence, json.createObjectNode().put("approved", result.path("approved").asBoolean()));
    }

    record TerminalReceipt(String evidence, JsonNode result) {}

    private HttpRequest.Builder request(Connector connector, String dispatchId)
    {
        return HttpRequest.newBuilder(connector.endpoint()).timeout(Duration.ofSeconds(8)).header("X-Cad-Dispatch-Id", dispatchId);
    }

    private JsonNode exchange(Connector connector, HttpRequest.Builder request) throws Exception
    {
        if (connector.secret() != null) request.header("Authorization", "Bearer " + connector.secret());
        var exchange = http.sendAsync(request.build(), info -> new ReviewBody());
        try
        {
            var response = exchange.get(8, TimeUnit.SECONDS);
            if (response.statusCode() != 200) throw new IllegalStateException("Connector response unknown");
            return json.readTree(response.body());
        }
        finally { if (!exchange.isDone()) exchange.cancel(true); }
    }

    private static final class ReviewBody implements HttpResponse.BodySubscriber<byte[]>
    {
        private final HttpResponse.BodySubscriber<byte[]> body = HttpResponse.BodySubscribers.ofByteArray();
        private Flow.Subscription subscription;
        private long size;

        public CompletionStage<byte[]> getBody() { return body.getBody(); }
        public void onSubscribe(Flow.Subscription value) { subscription = value; body.onSubscribe(value); }
        public void onNext(List<ByteBuffer> buffers)
        {
            for (ByteBuffer buffer : buffers) size += buffer.remaining();
            if (size <= 4096) body.onNext(buffers);
            else
            {
                subscription.cancel();
                body.onError(new IllegalStateException("Connector response too large"));
            }
        }
        public void onError(Throwable error) { body.onError(error); }
        public void onComplete() { body.onComplete(); }
    }
}
