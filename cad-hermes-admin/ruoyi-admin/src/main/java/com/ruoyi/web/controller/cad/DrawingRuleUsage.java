package com.ruoyi.web.controller.cad;

import java.math.BigDecimal;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 图版随归档记录当时的发布版。改图和离线重试允许引用同企业历史版本。
 * @author wwj
 */
record DrawingRuleUsage(long tenant, String series, String operation, String end, String release, int version,
    BigDecimal side)
{
    private static final JsonMapper JSON = JsonMapper.builder()
        .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY, DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
        .build();

    static DrawingRuleUsage parse(JdbcTemplate jdbc, long user, String input)
    {
        if (input == null) return null;
        if (input.length() > 2048) throw invalid();
        JsonNode data;
        try {
            data = JSON.readTree(input);
        } catch (JacksonException error) {
            throw invalid();
        }
        if (data == null || !data.isObject() || data.size() != 6) throw invalid();
        String series = code(data.path("series"));
        String operation = code(data.path("operation"));
        String end = code(data.path("end"));
        JsonNode number = data.path("version");
        JsonNode size = data.path("side");
        if (!List.of("left", "right").contains(end) || !number.isIntegralNumber() || !number.canConvertToInt()
            || number.asInt() < 0 || !size.isNumber() || !Double.isFinite(size.asDouble())) throw invalid();
        BigDecimal side = size.decimalValue().stripTrailingZeros();
        if (side.scale() > 3 || side.signum() <= 0 || side.compareTo(BigDecimal.valueOf(10000)) > 0) throw invalid();
        JsonNode id = data.path("releaseId");
        if (number.asInt() == 0 ? !id.isNull() : !id.isString() || !id.stringValue().matches(DrawingJobController.JOB_ID))
            throw invalid();
        long tenant = DrawingFeedbackService.member(jdbc, user, false).tenant();
        var usage = new DrawingRuleUsage(tenant, series, operation, end, id.stringValue(), number.asInt(), side);
        // 离线补传可引用已过期或已撤销的原版，但图版不可能提前命中尚未生效的规则。
        if (usage.release != null && jdbc.queryForList("""
            select id from cad_rule_release where tenant_id=? and id=? and series=? and operation_name=?
              and end_side=? and version=? and side=? and valid_from<=?
            """, String.class, tenant, usage.release, series, operation, end, usage.version, side,
            DrawingRuleQueries.today()).isEmpty())
            throw conflict();
        return usage;
    }

    void insert(JdbcTemplate jdbc, String job)
    {
        jdbc.update("""
            insert into cad_rule_usage (job_id,tenant_id,series,operation_name,end_side,release_id,version,side)
            values (?,?,?,?,?,?,?,?)
            """, job, tenant, series, operation, end, release, version, side);
    }

    void verifyRetry(JdbcTemplate jdbc, String job)
    {
        var matches = jdbc.queryForList("""
            select job_id from cad_rule_usage where job_id=? and tenant_id=? and series=? and operation_name=?
              and end_side=? and version=? and side=? and (release_id=? or (release_id is null and ? is null))
            for update
            """, String.class, job, tenant, series, operation, end, version, side, release, release);
        if (matches.isEmpty()) throw conflict();
    }

    private static String code(JsonNode field)
    {
        if (!field.isString()) throw invalid();
        String text = field.stringValue();
        if (text.isEmpty() || text.length() > 64 || !text.equals(DrawingRuleRequest.trim(text))
            || text.chars().anyMatch(Character::isISOControl)) throw invalid();
        return text;
    }

    private static ResponseStatusException invalid()
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "请核对图版的方头规则和尺寸");
    }

    private static ResponseStatusException conflict()
    {
        return new ResponseStatusException(HttpStatus.CONFLICT, "方头信息与企业发布记录或原图版不符");
    }
}
