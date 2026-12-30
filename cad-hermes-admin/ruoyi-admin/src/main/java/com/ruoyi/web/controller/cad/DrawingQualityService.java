package com.ruoyi.web.controller.cad;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.json.JsonMapper;

/** @author wwj */
@Service
public class DrawingQualityService
{
    public enum Metric
    {
        FIRST, RATED, PASSED, FEEDBACK, RESOLVED;

        boolean tickets()
        {
            return this == FEEDBACK || this == RESOLVED;
        }
    }

    public record Row(String drawingId, String ruleVersion, @JsonInclude(JsonInclude.Include.ALWAYS) String rating,
        LocalDateTime createdAt, @JsonInclude(JsonInclude.Include.NON_NULL) String ticketId,
        @JsonInclude(JsonInclude.Include.NON_NULL) String state) {}

    public record Result(List<String> versions, long first, long rated, long passed, long feedback, long resolved,
        List<Row> rows, long total) {}

    private static final class Summary
    {
        final List<String> versions = new ArrayList<>();
        long first, rated, passed, feedback, resolved;

        void add(ResultSet row, String version, String selected) throws SQLException
        {
            versions.add(version);
            if (selected != null && !selected.equals(version)) return;
            first += row.getLong("first_count");
            rated += row.getLong("rated_count");
            passed += row.getLong("passed_count");
            feedback += row.getLong("feedback_count");
            resolved += row.getLong("resolved_count");
        }

        long total(Metric metric)
        {
            if (metric == null) return 0;
            return switch (metric)
            {
                case FIRST -> first;
                case RATED -> rated;
                case PASSED -> passed;
                case FEEDBACK -> feedback;
                case RESOLVED -> resolved;
            };
        }
    }

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    public DrawingQualityService(JdbcTemplate jdbc, JsonMapper json)
    {
        this.jdbc = jdbc;
        this.json = json;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Result query(Long user, String from, String to, String ruleVersion, Metric metric, int page, int size)
    {
        var manager = DrawingFeedbackService.member(jdbc, user, true);
        if (page < 1 || size < 1 || size > 100) throw invalid("页码须为正整数，每页 1 至 100 条");
        if (ruleVersion != null)
        {
            // 与归档共用长度口径，筛选时仍精确匹配版本列表中的原文。
            String trimmed = DrawingMeasurementRequest.trimText(ruleVersion);
            if (trimmed.isEmpty() || trimmed.length() > 512) throw invalid("请核对规则版本");
        }
        LocalDate start = date(from);
        LocalDate end = date(to);
        if (start != null && end != null && start.isAfter(end)) throw invalid("归档开始日期不能晚于结束日期");
        var sql = new DrawingQualitySql(jdbc, manager.tenant(), start, end);
        var summary = new Summary();
        jdbc.query(sql.summary(), row -> {
            summary.add(row, sql.version(row, json), ruleVersion);
        }, sql.arguments());
        summary.versions.sort(String::compareTo);
        long total = summary.total(metric);
        List<Row> rows = (page - 1L) * size >= total ? List.of() : details(sql, ruleVersion, metric, page, size);
        return new Result(summary.versions, summary.first, summary.rated, summary.passed, summary.feedback,
            summary.resolved, rows, total);
    }

    private List<Row> details(DrawingQualitySql sql, String version, Metric metric, int page, int size)
    {
        return jdbc.query(sql.details(metric, version != null), (row, index) -> {
            String rating = row.getString("rating");
            return new Row(row.getString("id"), sql.version(row, json),
                "PASS".equals(rating) || "ISSUE".equals(rating) ? rating : null,
                row.getObject("created_at", LocalDateTime.class),
                metric.tickets() ? row.getString("ticket_id") : null, metric.tickets() ? row.getString("state") : null);
        }, sql.pageArguments(version, page, size));
    }

    private static LocalDate date(String value)
    {
        if (value == null) return null;
        try
        {
            LocalDate date = LocalDate.parse(value);
            if (value.length() != 10 || date.getYear() < 1000) throw invalid("归档日期须为 yyyy-MM-dd");
            return date;
        }
        catch (DateTimeParseException error)
        {
            throw invalid("请使用有效的归档日期 yyyy-MM-dd");
        }
    }

    private static ResponseStatusException invalid(String reason)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, reason);
    }
}
