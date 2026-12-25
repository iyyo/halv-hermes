package com.ruoyi.web.controller.cad;

import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.core.domain.AjaxResult;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Comparator;
import java.nio.charset.StandardCharsets;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
@Anonymous
@RestController
@RequestMapping("/cad/desktop/account-usage")
@Transactional(readOnly = true)
public class DesktopUsageHistoryController
{
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final String KEY = "X-Cad-Desktop-Key";
    private static final String DEVICE = "X-Cad-Desktop-Device";

    private record Source(String table, String time, String id, String label, String model, String version,
                          String status, String detail) { }
    private static final Map<String, Source> SOURCES = Map.of(
        "chat", new Source("cad_desktop_chat_turn", "created_at", "id", "left(question, 120)", "model", "null", "status",
            "question, answer, model, status, duration_ms as durationMs"),
        "skill", new Source("cad_skill_usage", "used_at", "event_id", "skill_id", "null", "version", "null",
            "skill_id as label, version"),
        "drawing", new Source("cad_desktop_drawing_archive", "created_at", "id", "name", "null", "null", "null",
            "name as label, case when pdf is null then 'DWG' else 'DWG、PDF' end as formats"));

    private final JdbcTemplate jdbc;
    private final DesktopKeys keys;

    public DesktopUsageHistoryController(JdbcTemplate jdbc, DesktopKeys keys)
    {
        this.jdbc = jdbc;
        this.keys = keys;
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> requestError(ResponseStatusException error)
    {
        return ResponseEntity.status(error.getStatusCode())
            .body(AjaxResult.error(error.getStatusCode().value(), error.getReason()));
    }

    @GetMapping("/month")
    public AjaxResult month(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device,
        @RequestParam @DateTimeFormat(pattern = "uuuu-MM") YearMonth month)
    {
        long user = user(key, device);
        LocalDate start = month.atDay(1);
        LocalDate end = start.plusMonths(1);
        Map<String, Map<String, Object>> days = new LinkedHashMap<>();
        start.datesUntil(end).forEach(day -> days.put(day.toString(), new LinkedHashMap<>(Map.of(
            "date", day.toString(), "chat", 0, "skill", 0, "drawing", 0, "checkedIn", false))));
        SOURCES.forEach((kind, source) -> {
            String sql = "select cast(%s as date) as usage_day, count(*) as total from %s where user_id = ? and %s >= ? and %s < ? group by cast(%s as date)"
                .formatted(source.time(), source.table(), source.time(), source.time(), source.time());
            jdbc.queryForList(sql, user, boundary(start), boundary(end)).forEach(row ->
                days.get(row.get("usage_day").toString()).put(kind, row.get("total")));
        });
        jdbc.queryForList("select checkin_date from cad_points_ledger where user_id = ? and checkin_date >= ? and checkin_date < ?",
            java.sql.Date.class, user, start, end).forEach(day -> days.get(day.toString()).put("checkedIn", true));
        return AjaxResult.success(Map.of("month", month.toString(), "today", LocalDate.now(ZONE).toString(), "days", days.values()));
    }

    @GetMapping("/events")
    public AjaxResult events(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device,
        @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
        @RequestParam(defaultValue = "all") String kind, @RequestParam(defaultValue = "20") int limit,
        @RequestParam(required = false) String cursor)
    {
        long user = user(key, device);
        if (!kind.equals("all")) source(kind);
        int size = pageSize(limit);
        String scope = date + "/" + kind;
        String[] after = cursor(cursor, scope, 3);
        Map<String, Long> counts = new LinkedHashMap<>();
        List<Map<String, Object>> rows = new ArrayList<>();
        SOURCES.forEach((type, source) -> {
            String where = " from %s where user_id = ? and %s >= ? and %s < ?"
                .formatted(source.table(), source.time(), source.time());
            List<Object> bound = List.of(user, boundary(date), boundary(date.plusDays(1)));
            counts.put(type, jdbc.queryForObject("select count(*)" + where, Long.class, bound.toArray()));
            if (kind.equals("all") || kind.equals(type)) {
                String sql = "select '%s' as kind, trim(cast(%s as char(64))) as id, %s as occurredAt, %s as label, %s as model, %s as version, %s as status"
                    .formatted(type, source.id(), source.time(), source.label(), source.model(), source.version(), source.status()) + where;
                List<Object> args = new ArrayList<>(bound);
                if (after != null) {
                    sql += " and (%s < ? or (%s = ? and (? < ? or (? = ? and trim(cast(%s as char(64))) < ?))))"
                        .formatted(source.time(), source.time(), source.id());
                    args.addAll(List.of(timestamp(after[0]), timestamp(after[0]), type, after[1], type, after[1], after[2]));
                }
                args.add(size + 1);
                rows.addAll(jdbc.queryForList(sql + " order by occurredAt desc, id desc limit ?", args.toArray()));
            }
        });
        rows.sort(Comparator.<Map<String, Object>, LocalDateTime>comparing(row -> timestamp(displayTime(row.get("occurredAt"))))
            .thenComparing(row -> row.get("kind").toString()).thenComparing(row -> row.get("id").toString()).reversed());
        if (rows.size() > size + 1) rows.subList(size + 1, rows.size()).clear();
        var names = new java.util.HashMap<String, String>();
        for (Map<String, Object> row : rows) {
            if ("skill".equals(row.get("kind"))) {
                String skill = row.get("label").toString();
                String version = row.get("version").toString();
                String name = names.computeIfAbsent(skill + "/" + version, ignored -> skillName(skill, version));
                row.put("label", name);
            }
        }
        return AjaxResult.success(page(rows, size, scope, "occurredAt", "kind", "id", Map.of("date", date.toString(), "counts", counts)));
    }

    @GetMapping("/events/{kind}/{id}")
    public AjaxResult detail(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device, @PathVariable String kind, @PathVariable String id)
    {
        long user = user(key, device);
        Source source = source(kind);
        var rows = jdbc.queryForList("select %s as occurredAt, %s from %s where user_id = ? and %s = ?"
            .formatted(source.time(), source.detail(), source.table(), source.id()), user, identifier(kind, id));
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "用量记录不存在");
        var sourceRow = rows.get(0);
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("kind", kind);
        row.put("id", id);
        row.put("occurredAt", displayTime(sourceRow.get("occurredAt")));
        for (String field : List.of("question", "answer", "model", "status", "durationMs", "label", "version", "formats")) {
            if (sourceRow.containsKey(field)) row.put(field, sourceRow.get(field));
        }
        return AjaxResult.success(row);
    }

    @GetMapping("/points")
    public AjaxResult points(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device,
        @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
        @RequestParam(defaultValue = "20") int limit, @RequestParam(required = false) String cursor)
    {
        long user = user(key, device);
        int size = pageSize(limit);
        String scope = "points/" + date;
        String[] after = cursor(cursor, scope, 1);
        String sql = """
            select p.id, p.description, p.delta, p.created_at as occurredAt,
                (select coalesce(sum(t.delta), 0) from cad_points_ledger t where t.user_id = p.user_id and t.id <= p.id) as balanceAfter
            from cad_points_ledger p where p.user_id = ?
            """;
        List<Object> args = new ArrayList<>(List.of(user));
        if (date != null) {
            sql += " and p.created_at >= ? and p.created_at < ?";
            args.addAll(List.of(boundary(date), boundary(date.plusDays(1))));
        }
        if (after != null) {
            sql += " and p.id < ?";
            args.add(identifier("chat", after[0]));
        }
        args.add(size + 1);
        return AjaxResult.success(page(jdbc.queryForList(sql + " order by p.id desc limit ?", args.toArray()),
            size, scope, "id", null, null, Map.of()));
    }

    private long user(String key, String device)
    {
        Long id = keys.authorizedUser(key, device);
        if (id == null || id <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "桌面授权无效");
        return id;
    }

    private static Source source(String kind)
    {
        Source source = SOURCES.get(kind);
        if (source == null) throw bad("无效的记录类型");
        return source;
    }

    private static Object identifier(String kind, String id)
    {
        if (!kind.equals("chat")) {
            if (!id.matches("[0-9a-f-]{36}")) throw bad("无效的记录编号");
            return id;
        }
        try { return Long.parseLong(id); }
        catch (NumberFormatException error) { throw bad("无效的记录编号"); }
    }

    private static int pageSize(int limit)
    {
        if (limit < 1 || limit > 50) throw bad("分页大小必须介于 1 和 50");
        return limit;
    }

    private static LocalDateTime boundary(LocalDate date) { return date.atStartOfDay(); }

    private static LocalDateTime timestamp(String value)
    {
        try { return LocalDateTime.parse(value); }
        catch (java.time.format.DateTimeParseException error) { throw bad("无效的分页游标"); }
    }

    private static String displayTime(Object value)
    {
        if (value instanceof Timestamp time) return time.toLocalDateTime().toString();
        return value.toString();
    }

    private String skillName(String id, String version)
    {
        var rows = jdbc.queryForList("select manifest from cad_skill_package where skill_id = ? and version = ?", String.class, id, version);
        if (rows.isEmpty()) return id;
        try {
            String name = com.alibaba.fastjson2.JSON.parseObject(rows.get(0)).getString("name");
            return name == null || name.isBlank() ? id : name;
        } catch (com.alibaba.fastjson2.JSONException error) { return id; }
    }

    private static String[] cursor(String cursor, String scope, int fields)
    {
        if (cursor == null) return null;
        if (cursor.length() > 256) throw bad("无效的分页游标");
        try {
            String data = new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
            String prefix = scope + "|";
            if (data.startsWith(prefix)) {
                String[] result = data.substring(prefix.length()).split("\\|", -1);
                if (result.length == fields) return result;
            }
        } catch (IllegalArgumentException ignored) { }
        throw bad("无效的分页游标");
    }

    private static Map<String, Object> page(List<Map<String, Object>> rows, int size, String scope,
        String first, String second, String third, Map<String, Object> extra)
    {
        rows.forEach(row -> row.put("occurredAt", displayTime(row.get("occurredAt"))));
        List<Map<String, Object>> items = rows.subList(0, Math.min(rows.size(), size));
        Map<String, Object> result = new LinkedHashMap<>(extra);
        result.put("items", items);
        String next = null;
        if (rows.size() > size) {
            var row = items.get(size - 1);
            String value = scope + "|" + row.get(first);
            if (second != null) value += "|" + row.get(second) + "|" + row.get(third);
            next = Base64.getUrlEncoder().withoutPadding().encodeToString(value.getBytes(StandardCharsets.UTF_8));
        }
        result.put("nextCursor", next);
        return result;
    }

    private static ResponseStatusException bad(String message)
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }
}
