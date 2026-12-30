package com.ruoyi.web.controller.cad;

import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.fields;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.target;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.text;
import static com.ruoyi.web.controller.cad.DrawingBalloonRequest.uuid;

import com.ruoyi.web.controller.cad.DrawingBalloonRequest.Target;
import java.util.HashSet;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * 报告请求只包含设计清单和选定的工件范围。实测、人员和时间由服务端读取。
 * @author wwj
 */
final class DrawingReportRequest
{
    private static final Set<String> CHANGES = Set.of("initial", "same", "new", "recheck");

    record Create(Target target, long revision, String batch, String piece, String requestId, JsonNode points) {}
    record History(Target target, int page) {}
    record Read(Target target, String id) {}

    private DrawingReportRequest() {}

    static History history(JsonNode body)
    {
        fields(body, "jobId", "operation", "mode", "page");
        JsonNode page = body.get("page");
        if (!page.isIntegralNumber() || !page.canConvertToInt() || page.intValue() < 1)
            throw invalid("检验草稿页码必须为正整数");
        return new History(target(body), page.intValue());
    }

    static Read read(JsonNode body)
    {
        fields(body, "jobId", "operation", "mode", "id");
        return new Read(target(body), uuid(body.get("id")));
    }

    static Create create(JsonNode body)
    {
        fields(body, "jobId", "operation", "mode", "revision", "batch", "piece", "requestId", "points");
        JsonNode revision = body.get("revision");
        if (!revision.isIntegralNumber() || !revision.canConvertToLong() || revision.longValue() < 1
            || revision.longValue() > DrawingBalloonRequest.MAX_REVISION)
            throw invalid("请指定已保存的气泡修订号");
        return new Create(target(body), revision.longValue(), text(body.get("batch"), 64), text(body.get("piece"), 64),
            uuid(body.get("requestId")), points(body.get("points")));
    }

    private static JsonNode points(JsonNode source)
    {
        if (!source.isArray() || source.isEmpty() || source.size() > 8192)
            throw invalid("检验草稿须包含 1 至 8192 个测点");
        JsonNode points = source.deepCopy();
        var seen = new HashSet<String>();
        for (JsonNode node : points)
        {
            ObjectNode point = fields(node, "key", "number", "signature", "itemId", "positionId", "change", "design");
            JsonNode number = point.get("number");
            if (!number.isIntegralNumber() || !number.canConvertToInt()
                || number.intValue() < 1 || number.intValue() > 999999)
                throw invalid("气泡编号必须为 1 至 999999 的整数");
            if (!point.get("change").isString() || !CHANGES.contains(point.get("change").stringValue()))
                throw invalid("气泡变更状态无效");
            point.put("key", text(point.get("key"), 1024));
            point.put("signature", text(point.get("signature"), 128));
            point.put("itemId", text(point.get("itemId"), 512));
            point.put("positionId", text(point.get("positionId"), 512));
            if (!seen.add(pointKey(point))) throw invalid("检验特性中存在重复测点");
            var design = DrawingMeasurementRequest.design(point.get("design"),
                point.get("itemId").stringValue(), point.get("positionId").stringValue());
            checkUnitAndLimits(design);
            point.set("design", design);
        }
        return points;
    }

    private static void checkUnitAndLimits(JsonNode design)
    {
        String dimension = design.get("dimensionId").stringValue();
        boolean angle = dimension.endsWith("countersink-angle-dimension") || dimension.endsWith("-square-note-1")
            || dimension.endsWith("-chamfer-note-1");
        String unit = dimension.endsWith("-roughness") ? "μm" : "mm";
        if (angle) unit = "°";
        if (!unit.equals(design.get("unit").stringValue())) throw invalid("检验特性单位与尺寸标注不符");
        var lower = design.get("lowerLimit");
        var upper = design.get("upperLimit");
        if (lower.isNumber() && upper.isNumber() && lower.decimalValue().compareTo(upper.decimalValue()) > 0)
            throw invalid("检验特性下限不能大于上限");
    }

    static String pointKey(JsonNode point)
    {
        return point.get("itemId").stringValue() + '\0' + point.get("positionId").stringValue();
    }

    private static ResponseStatusException invalid(String message)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
