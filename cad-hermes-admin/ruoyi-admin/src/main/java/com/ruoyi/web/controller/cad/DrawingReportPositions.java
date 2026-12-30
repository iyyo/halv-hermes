package com.ruoyi.web.controller.cad;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 用气泡键中的特性路径核对测点，旧图版也能识别成对调换的特征和测点后缀。
 * @author wwj
 */
final class DrawingReportPositions
{
    private record FlangeDimension(String feature, String dimension) {}

    private static final Map<String, FlangeDimension> FLANGE_DIMENSIONS = Map.of(
        "outerDiameter", new FlangeDimension("outer", "outer-dimension"),
        "boreDiameter", new FlangeDimension("bore", "bore-dimension"),
        "thickness", new FlangeDimension("body", "thickness-dimension"),
        "raisedFace.diameter", new FlangeDimension("raised-face", "raised-face-diameter-dimension"),
        "raisedFace.height", new FlangeDimension("raised-face", "raised-face-height-dimension"));
    private static final Pattern SQUARE_LABEL = Pattern.compile("对边 ([0-9]+(?:\\.[0-9]+)?)°");

    private final Map<String, Map<String, String>> squareSides = new HashMap<>();

    void verify(JsonNode point, JsonNode design)
    {
        String feature = design.get("featureId").stringValue();
        String dimension = design.get("dimensionId").stringValue();
        String item = point.get("itemId").stringValue();
        String path = item.substring(design.get("drawingId").stringValue().length() + 1);
        String position = point.get("positionId").stringValue();
        if ("flange".equals(design.get("part").stringValue()))
        {
            var expected = FLANGE_DIMENSIONS.get(path);
            if (expected != null && (!expected.feature().equals(feature) || !expected.dimension().equals(dimension)))
                throw conflict("法兰气泡与加工特征或尺寸标注不符");
            if (Set.of("outer", "bore", "raised-face", "body").contains(feature))
            {
                String instance = "body".equals(feature) ? "group" : feature;
                if (!position.equals(item + "/" + instance)) throw conflict("法兰测点与加工特征不符");
            }
            return;
        }

        if (path.startsWith("segment-") && (!path.equals(dimension)
            || !Set.of(feature + "-length", feature + "-diameter", feature + "-roughness").contains(path)))
            throw conflict("阀杆气泡与轴段或尺寸标注不符");
        if (path.startsWith("stem-detail-") && !path.startsWith(feature + "/"))
            throw conflict("阀杆气泡与加工特征不符");
        String base = item + "/" + feature;
        if (feature.endsWith("-square") && item.endsWith("/side") && position.startsWith(base))
        {
            squareSides.computeIfAbsent(item, ignored -> new HashMap<>())
                .put(position.substring(base.length()), design.get("positionLabel").stringValue());
            return;
        }
        if (!position.equals(base)) throw conflict("阀杆测点与轴段或加工特征不符");
    }

    void verifySquareSides()
    {
        for (var labels : squareSides.values())
        {
            if (labels.keySet().equals(Set.of(""))) continue;
            if (!labels.keySet().equals(Set.of("/0", "/90")))
                throw conflict("方头对边须保留旧版单测点或完整的 0° 和 90° 两个测点");
            // ID 是相对方向，桌面标准标签为实际转角。旧版自定义标签没有角度约定。
            var first = SQUARE_LABEL.matcher(labels.get("/0"));
            var second = SQUARE_LABEL.matcher(labels.get("/90"));
            if (first.matches() && second.matches()
                && Double.parseDouble(first.group(1)) + 90 != Double.parseDouble(second.group(1)))
                throw conflict("方头对边方向与测点位置不符");
        }
    }

    private static ResponseStatusException conflict(String message)
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, message);
    }
}
