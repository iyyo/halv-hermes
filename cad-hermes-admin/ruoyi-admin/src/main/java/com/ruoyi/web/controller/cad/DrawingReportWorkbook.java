package com.ruoyi.web.controller.cad;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Map;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.Font;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.usermodel.IndexedColors;
import org.apache.poi.ss.usermodel.PrintSetup;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.VerticalAlignment;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.streaming.SXSSFWorkbook;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.MissingNode;

/**
 * 按归档顺序逐点输出检验草稿，测量状态和改版复验要求各自保留。
 * @author wwj
 */
final class DrawingReportWorkbook
{
    private static final int HEADER_ROW = 4;
    private static final int LAST_PRINT_COLUMN = 14;
    private static final BigDecimal THREAD_ROUNDOFF_MM = new BigDecimal("1E-12");
    private static final Pattern THREAD_DIMENSION = Pattern.compile(
        "stem-detail-[1-9][0-9]*-thread-(?:diameter|length|rootDiameter|drillDiameter|drillDepth|tipDepth)-dimension");
    private static final String[] HEADINGS = {
        "显示号", "检验特性", "测点", "图纸要求", "单位", "名义值", "下限", "上限", "CAD 回读",
        "实测读数", "测量状态", "变更", "待复核原因", "特性 ID", "测点 ID",
        "量具", "量具编号", "有效期至", "测量环境", "测量人 ID", "实测时间（UTC）", "实测记录 ID", "上次记录 ID",
        "图纸 ID", "零件", "规则版本", "特征 ID", "尺寸 ID", "图元句柄", "气泡键", "气泡签名",
        "上次实测读数", "公差（同行单位）"
    };
    private static final int[] WIDTHS = {
        10, 20, 18, 34, 9, 14, 14, 14, 16, 28, 13, 12, 22, 24, 24,
        20, 20, 14, 32, 22, 33, 40, 40, 40, 12, 22, 32, 32, 18, 48, 24, 28, 20
    };

    private DrawingReportWorkbook() {}

    static byte[] write(JsonNode meta, JsonNode points, Map<String, JsonNode> measurements)
    {
        return write(meta, points, measurements, MissingNode.getInstance());
    }

    static byte[] write(JsonNode meta, JsonNode points, Map<String, JsonNode> measurements, JsonNode plan)
    {
        if (!points.isArray() || points.isEmpty() || points.size() > 8192)
            throw new IllegalArgumentException("检验作业表须包含 1 至 8192 个测点");
        try (SXSSFWorkbook workbook = new SXSSFWorkbook())
        {
            workbook.setCompressTempFiles(true);
            Sheet sheet = workbook.createSheet("检验作业表");
            layout(sheet, HEADER_ROW + points.size());
            CellStyle body = workbook.createCellStyle();
            body.setDataFormat(workbook.createDataFormat().getFormat("@"));
            body.setVerticalAlignment(VerticalAlignment.CENTER);
            body.setWrapText(true);
            CellStyle heading = heading(workbook, body);
            header(sheet, meta, body, heading);

            int index = HEADER_ROW + 1;
            for (JsonNode point : points)
            {
                String itemId = point.required("itemId").stringValue();
                String positionId = point.required("positionId").stringValue();
                JsonNode record = measurements.getOrDefault(DrawingReportRequest.pointKey(point), MissingNode.getInstance());
                detail(sheet.createRow(index++), body, point, record, itemId, positionId);
            }
            changes(workbook, body, heading, points, plan.path("rows"));
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            workbook.write(bytes);
            return bytes.toByteArray();
        }
        catch (IOException error)
        {
            throw new UncheckedIOException("生成检验作业表失败", error);
        }
    }

    private static void layout(Sheet sheet, int lastRow)
    {
        for (int column = 0; column < WIDTHS.length; column++)
            sheet.setColumnWidth(column, WIDTHS[column] * 256);
        sheet.createFreezePane(1, HEADER_ROW + 1);
        sheet.setAutoFilter(new CellRangeAddress(HEADER_ROW, lastRow, 0, HEADINGS.length - 1));
        sheet.setRepeatingRows(new CellRangeAddress(0, HEADER_ROW, -1, -1));
        // 纸面保留至测点 ID，右侧量具、记录和图元追溯列在工作簿内查看。
        sheet.getWorkbook().setPrintArea(0, 0, LAST_PRINT_COLUMN, 0, lastRow);
        sheet.setPrintGridlines(true);
        sheet.setFitToPage(true);
        sheet.setAutobreaks(true);
        PrintSetup print = sheet.getPrintSetup();
        print.setPaperSize(PrintSetup.A3_PAPERSIZE);
        print.setLandscape(true);
        print.setFitWidth((short) 1);
        print.setFitHeight((short) 0);
        sheet.getFooter().setCenter("检验作业表（草稿）    第 &P 页 / 共 &N 页");
    }

    private static CellStyle heading(Workbook workbook, CellStyle body)
    {
        Font font = workbook.createFont();
        font.setBold(true);
        CellStyle heading = workbook.createCellStyle();
        heading.cloneStyleFrom(body);
        heading.setFont(font);
        heading.setAlignment(HorizontalAlignment.CENTER);
        heading.setFillForegroundColor(IndexedColors.GREY_25_PERCENT.getIndex());
        heading.setFillPattern(FillPatternType.SOLID_FOREGROUND);
        return heading;
    }

    private static void header(Sheet sheet, JsonNode meta, CellStyle body, CellStyle heading)
    {
        Row title = sheet.createRow(0);
        title.setHeightInPoints(26);
        merged(title, 0, LAST_PRINT_COLUMN, heading, "检验作业表（内置草稿，待审核）");
        Row scope = sheet.createRow(1);
        scope.setHeightInPoints(48);
        merged(scope, 0, 3, body, "工序  " + text(meta, "operation"));
        merged(scope, 4, 8, body, "批次  " + text(meta, "batch"));
        merged(scope, 9, LAST_PRINT_COLUMN, body, "件号  " + text(meta, "piece"));

        Row archive = sheet.createRow(2);
        archive.setHeightInPoints(22);
        merged(archive, 0, 3, body, "图版 ID  " + text(meta, "jobId"));
        merged(archive, 4, 8, body, "报告 ID  " + text(meta, "id"));
        merged(archive, 9, LAST_PRINT_COLUMN, body, "归档时间（UTC）  " + text(meta, "createdAt"));

        Row summary = sheet.createRow(3);
        summary.setHeightInPoints(22);
        String mode = switch (text(meta, "mode"))
        {
            case "group" -> "按组";
            case "hole" -> "逐孔";
            default -> throw new IllegalArgumentException("标泡模式无效");
        };
        merged(summary, 0, 3, body, "标泡  " + mode + "    排布修订  " + text(meta, "revision"));
        merged(summary, 4, 8, body, "测点数  " + text(meta, "pointCount") + "    已测  " + text(meta, "measuredCount"));
        merged(summary, 9, LAST_PRINT_COLUMN, body, "请求 ID  " + text(meta, "requestId"));
        Row labels = sheet.createRow(HEADER_ROW);
        labels.setHeightInPoints(28);
        cells(labels, heading, HEADINGS);
    }

    private static void changes(Workbook workbook, CellStyle body, CellStyle heading, JsonNode points, JsonNode rows)
    {
        var changes = DrawingReportChange.byNumber(points, rows);
        if (changes.isEmpty()) return;

        Sheet sheet = workbook.createSheet("改版清单");
        sheet.setColumnWidth(0, 10 * 256);
        sheet.setColumnWidth(1, 12 * 256);
        sheet.setColumnWidth(2, 32 * 256);
        sheet.setColumnWidth(3, 64 * 256);
        sheet.createFreezePane(1, 1);
        sheet.setAutoFilter(new CellRangeAddress(0, changes.size(), 0, 3));
        sheet.setRepeatingRows(new CellRangeAddress(0, 0, -1, -1));
        sheet.setFitToPage(true);
        sheet.getPrintSetup().setFitWidth((short) 1);
        sheet.getPrintSetup().setFitHeight((short) 0);
        sheet.getFooter().setCenter("改版清单（草稿）    第 &P 页 / 共 &N 页");
        cells(sheet.createRow(0), heading, "显示号", "变更", "检验特性", "特性 ID");
        int index = 1;
        for (var entry : changes.entrySet())
        {
            var change = entry.getValue();
            cells(sheet.createRow(index++), body, displayNumber(entry.getKey().toString()),
                change.label(), change.name(), change.itemId());
        }
    }

    private static String displayNumber(String number)
    {
        return number.length() == 1 ? "0" + number : number;
    }

    private static void detail(Row row, CellStyle style, JsonNode point, JsonNode record,
                               String itemId, String positionId)
    {
        JsonNode design = point.required("design");
        JsonNode input = record.path("input");
        String change = DrawingReportChange.pointLabel(text(point, "change"));
        cells(row, style,
            displayNumber(text(point, "number")),
            text(design, "name"), text(design, "positionLabel"), text(design, "statement"), text(design, "unit"),
            text(design, "nominal"), text(design, "lowerLimit"), text(design, "upperLimit"), cadReading(design),
            reading(input.path("reading")), record.isMissingNode() ? "未测" : "待复核", change, reason(record),
            itemId, positionId, text(input, "instrument"), text(input, "gaugeId"), text(input, "validUntil"),
            text(input, "environment"), text(record, "operatorId"), text(record, "createdAt"), text(record, "id"),
            text(record, "previousId"), text(design, "drawingId"), text(design, "part"), text(design, "ruleVersion"),
            text(design, "featureId"), text(design, "dimensionId"), text(design, "handle"),
            text(point, "key"), text(point, "signature"), reading(record.path("previousReading")));
        tolerance(row, design);
    }

    private static void tolerance(Row row, JsonNode design)
    {
        Cell cell = row.createCell(HEADINGS.length - 1);
        if (!design.path("lowerLimit").isNumber() || !design.path("upperLimit").isNumber()) return;
        BigDecimal lower = design.get("lowerLimit").decimalValue();
        BigDecimal upper = design.get("upperLimit").decimalValue();
        int scale = Math.max(0, Math.max(lower.scale(), upper.scale()));
        int number = row.getRowNum() + 1;
        // 原始上下限保留十进制文本。Excel 按原精度计算，预览器直接读取独立计算的缓存。
        String lowerCell = "G" + number;
        String upperCell = "H" + number;
        cell.setCellFormula("IF(OR(" + lowerCell + "=\"\"," + upperCell + "=\"\"),\"\",ROUND("
            + upperCell + "-" + lowerCell + "," + scale + "))");
        cell.setCellValue(upper.subtract(lower).doubleValue());
    }

    private static String cadReading(JsonNode design)
    {
        JsonNode value = design.path("cadValue");
        String dimension = text(design, "dimensionId");
        // 仅消除与螺纹名义值重合的坐标运算尾差，保留其他回读的完整精度。
        if (value.isNumber() && "stem".equals(text(design, "part")) && "mm".equals(text(design, "unit"))
            && THREAD_DIMENSION.matcher(dimension).matches())
        {
            BigDecimal nominal = design.required("nominal").decimalValue();
            if (value.decimalValue().subtract(nominal).abs().compareTo(THREAD_ROUNDOFF_MM) <= 0)
                return nominal.stripTrailingZeros().toPlainString();
        }
        if (value.isNumber() && dimension.endsWith("countersink-angle-dimension"))
            return value.decimalValue().setScale(9, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString();
        // 盲孔深度取剖面两端坐标之差。消除坐标相减的浮点尾差，实测原文独立输出。
        if (value.isNumber() && ("blind-depth-dimension".equals(dimension) || "blind-tip-depth-dimension".equals(dimension)))
            return value.decimalValue().setScale(3, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString();
        return text(design, "cadValue");
    }

    private static String reading(JsonNode reading)
    {
        if (reading.isMissingNode()) return "";
        return switch (text(reading, "kind"))
        {
            case "NUMBER" -> reading.required("value").stringValue();
            case "GAUGE" -> "通端 " + (reading.required("go").booleanValue() ? "通过" : "不通过")
                + " · 止端 " + (reading.required("noGo").booleanValue() ? "通过" : "不通过");
            default -> throw new IllegalArgumentException("实测读数类型无效");
        };
    }

    private static String reason(JsonNode record)
    {
        if (record.isMissingNode()) return "";
        return switch (text(record, "reason"))
        {
            case "EXPIRED" -> "量具已过期";
            case "UNKNOWN_CALIBRATION" -> "量具有效期未填写";
            case "RULE_PENDING" -> "判定规则待签核";
            default -> throw new IllegalArgumentException("实测复核原因无效");
        };
    }

    private static String text(JsonNode node, String field)
    {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.decimalValue().toPlainString() : value.stringValue("");
    }

    private static void merged(Row row, int start, int end, CellStyle style, String value)
    {
        row.getSheet().addMergedRegion(new CellRangeAddress(row.getRowNum(), row.getRowNum(), start, end));
        cell(row, start, style, value);
    }

    private static void cells(Row row, CellStyle style, String... values)
    {
        for (int column = 0; column < values.length; column++)
            cell(row, column, style, values[column]);
    }

    private static void cell(Row row, int column, CellStyle style, String value)
    {
        // 明确写为文本，保留前导符号和尾零，公式前缀也按原文显示。
        Cell cell = row.createCell(column, CellType.STRING);
        cell.setCellStyle(style);
        cell.setCellValue(value);
    }
}
