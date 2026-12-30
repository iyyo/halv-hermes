package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import tools.jackson.databind.JsonNode;

/**
 * 从已校验的直接父子版检验清单提取单组通孔法兰的孔数变更。
 * 清单没有首孔角和旋向。重放以 0° 逆时针独立等分，仅核对相对孔位。
 * @author wwj
 */
public record DrawingRegressionSample(int schemaVersion, String kind, String ruleVersion, String units,
                                      BigDecimal outerDiameter, BigDecimal boreDiameter, BigDecimal pitchDiameter,
                                      BigDecimal holeDiameter, HolePattern before, HolePattern after)
{
    private static final String RULE = "flange-end-view/1";
    private static final BigDecimal MAX_DIAMETER = BigDecimal.valueOf(1_000_000);

    public record HolePattern(int holeCount, BigDecimal cadValue, List<String> positions)
    {
        public HolePattern
        {
            positions = List.copyOf(positions);
        }
    }

    private record Diameters(BigDecimal outer, BigDecimal bore, BigDecimal pitch, BigDecimal hole)
    {
        boolean fits(int count)
        {
            double circle = pitch.doubleValue();
            double diameter = hole.doubleValue();
            if (touches(circle, bore.doubleValue() + diameter) || touches(outer.doubleValue(), circle + diameter))
                return false;
            return count == 1 || !touches(circle * Math.sin(Math.PI / count), diameter);
        }
    }

    private record View(Diameters diameters, HolePattern pattern) {}

    static DrawingRegressionSample extract(JsonNode original, JsonNode repair)
    {
        try
        {
            String parent = original.path("jobId").stringValue("");
            String child = repair.path("jobId").stringValue("");
            String family = original.at("/items/0/design/drawingId").stringValue("");
            if (!parent.matches(DrawingJobController.JOB_ID) || !child.matches(DrawingJobController.JOB_ID)
                || !family.matches(DrawingJobController.JOB_ID) || child.equals(parent) || child.equals(family)
                || !parent.equals(repair.path("parentId").stringValue(""))
                || child.equals(original.path("parentId").stringValue(""))) return null;

            View before = view(original, family);
            View after = view(repair, family);
            if (before == null || after == null || !before.diameters.equals(after.diameters)
                || before.pattern.holeCount == after.pattern.holeCount) return null;
            Diameters sizes = before.diameters;
            return new DrawingRegressionSample(1, "FLANGE_HOLE_COUNT", RULE, "mm",
                sizes.outer, sizes.bore, sizes.pitch, sizes.hole, before.pattern, after.pattern);
        }
        catch (RuntimeException invalid)
        {
            // 历史清单缺损时不可用，不将原始清单或异常内容带入样本。
            return null;
        }
    }

    private static View view(JsonNode root, String family)
    {
        JsonNode version = root.path("schemaVersion");
        JsonNode items = root.path("items");
        if (!version.isIntegralNumber() || !version.canConvertToInt() || version.intValue() != 1
            || !items.isArray() || items.size() != 4) return null;

        var indexed = new HashMap<String, JsonNode>();
        var handles = new HashSet<Long>();
        for (JsonNode item : items)
        {
            JsonNode design = item.path("design");
            String handle = design.path("handle").stringValue("");
            if (!family.equals(design.path("drawingId").stringValue())
                || !"flange".equals(design.path("part").stringValue())
                || !RULE.equals(design.path("ruleVersion").stringValue())
                || !"mm".equals(design.path("unit").stringValue())
                || !design.path("lowerLimit").isNull() || !design.path("upperLimit").isNull()
                || !DrawingMeasurementRequest.CAD_HANDLE.matcher(handle).matches()
                || !handles.add(Long.parseUnsignedLong(handle, 16))) return null;
            indexed.put(item.path("itemId").stringValue(), item);
        }

        BigDecimal outer = diameter(indexed.get(family + "/outerDiameter"), "outer", "outer-dimension", "outer");
        BigDecimal bore = diameter(indexed.get(family + "/boreDiameter"), "bore", "bore-dimension", "bore");
        BigDecimal pitch = diameter(indexed.get(family + "/pitchDiameter"), "holes", "pitch-dimension", "group");
        JsonNode holes = indexed.get(family + "/holeDiameter");
        BigDecimal hole = diameter(holes, "holes", "hole-dimension", null);
        if (outer == null || bore == null || pitch == null || hole == null) return null;

        var sizes = new Diameters(outer, bore, pitch, hole);
        HolePattern pattern = pattern(holes);
        if (pattern == null || !sizes.fits(pattern.holeCount)) return null;
        return new View(sizes, pattern);
    }

    private static BigDecimal diameter(JsonNode item, String feature, String dimension, String position)
    {
        if (item == null || !item.path("positions").isArray()) return null;
        JsonNode design = item.path("design");
        if (!feature.equals(design.path("featureId").stringValue())
            || !dimension.equals(design.path("dimensionId").stringValue())) return null;
        if (position != null && (item.get("positions").size() != 1 || !matches(item, 0, position))) return null;

        JsonNode nominal = design.path("nominal");
        JsonNode reading = design.path("cadValue");
        if (!nominal.isNumber() || !reading.isNumber()) return null;
        double expected = nominal.asDouble();
        double actual = reading.asDouble();
        if (!Double.isFinite(expected) || expected <= 0 || !Double.isFinite(actual) || actual <= 0
            || Math.abs(actual - expected) > 1e-9) return null;
        BigDecimal value = number(nominal);
        return value.compareTo(MAX_DIAMETER) <= 0 ? value : null;
    }

    private static BigDecimal number(JsonNode node)
    {
        BigDecimal value = node.decimalValue().stripTrailingZeros();
        return value.scale() < 0 ? value.setScale(0) : value;
    }

    private static HolePattern pattern(JsonNode holes)
    {
        int count = holes.get("positions").size();
        if (count < 1 || count > 1994) return null;
        var positions = new ArrayList<String>(count);
        for (int index = 0; index < count; index++)
        {
            int divisor = BigInteger.valueOf(count).gcd(BigInteger.valueOf(index)).intValue();
            String relative = "hole-" + index / divisor + "-of-" + count / divisor;
            if (!matches(holes, index, relative)) return null;
            positions.add(relative);
        }
        return new HolePattern(count, number(holes.at("/design/cadValue")), positions);
    }

    private static boolean matches(JsonNode item, int index, String instance)
    {
        String expected = item.get("itemId").stringValue() + "/" + instance;
        return expected.equals(item.get("positions").get(index).path("id").stringValue());
    }

    // 与桌面法兰排布的边缘、弦长相切判据一致。
    private static boolean touches(double distance, double minimum)
    {
        return distance - minimum <= Math.ulp(1.0) * distance;
    }
}
