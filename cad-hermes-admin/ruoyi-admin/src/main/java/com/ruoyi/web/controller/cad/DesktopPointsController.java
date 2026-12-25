package com.ruoyi.web.controller.cad;

import java.sql.Date;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import com.ruoyi.common.annotation.Anonymous;
import com.ruoyi.common.annotation.Log;
import com.ruoyi.common.core.domain.AjaxResult;
import com.ruoyi.common.enums.BusinessType;

/** @author wwj */
@RestController
public class DesktopPointsController
{
    private static final String KEY = "X-Cad-Desktop-Key";
    private static final String DEVICE = "X-Cad-Desktop-Device";
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    private final JdbcTemplate jdbc;
    private final DesktopKeys keys;
    private final Clock clock;

    @Autowired
    public DesktopPointsController(JdbcTemplate jdbc, DesktopKeys keys)
    {
        this(jdbc, keys, Clock.system(BUSINESS_ZONE));
    }

    DesktopPointsController(JdbcTemplate jdbc, DesktopKeys keys, Clock clock)
    {
        this.jdbc = jdbc;
        this.keys = keys;
        this.clock = clock.withZone(BUSINESS_ZONE);
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AjaxResult> requestError(ResponseStatusException exception)
    {
        var status = exception.getStatusCode();
        String message = exception.getReason();
        if (message == null && status.value() == 401) message = "桌面授权无效";
        return ResponseEntity.status(status).body(AjaxResult.error(status.value(), message));
    }

    @Anonymous
    @Transactional(readOnly = true)
    @GetMapping("/cad/desktop/account-usage")
    public AjaxResult usage(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device)
    {
        long userId = user(key, device);
        long balance = balance(userId);
        return AjaxResult.success(Map.of(
            "checkin", status(userId, LocalDate.now(clock), balance),
            "chatTurns", jdbc.queryForObject("select count(*) from cad_desktop_chat_turn where user_id = ?", Long.class, userId),
            "skillInvocations", jdbc.queryForObject("select count(*) from cad_skill_usage where user_id = ?", Long.class, userId),
            "drawingArchives", jdbc.queryForObject("select count(*) from cad_desktop_drawing_archive where user_id = ?", Long.class, userId),
            "pointsHistory", history(userId, balance)));
    }

    @Anonymous
    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PostMapping("/cad/desktop/checkin")
    public AjaxResult checkin(@RequestHeader(value = KEY, required = false) String key,
        @RequestHeader(value = DEVICE, required = false) String device)
    {
        long userId = user(key, device);
        lockUser(userId);
        LocalDate today = LocalDate.now(clock);
        if (streak(userId, today) == 0)
        {
            int days = streak(userId, today.minusDays(1)) + 1;
            int reward = days % 7 == 0 ? 10 : 5;
            jdbc.update("""
                insert into cad_points_ledger (user_id, kind, delta, checkin_date, streak, description)
                values (?, 'checkin', ?, ?, ?, ?)
                """, userId, reward, Date.valueOf(today), days, "每日签到 · 连续第 " + days + " 天");
        }
        return AjaxResult.success(status(userId, today, balance(userId)));
    }

    public record Adjustment(int delta, String description) { }

    @Transactional(readOnly = true)
    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/points/{userId}")
    public AjaxResult account(@PathVariable long userId)
    {
        long balance = balance(userId);
        return AjaxResult.success(Map.of("balance", balance, "pointsHistory", history(userId, balance)));
    }

    @Transactional
    @PreAuthorize("@ss.hasRole('admin')")
    @Log(title = "CAD 积分调整", businessType = BusinessType.UPDATE)
    @PostMapping("/cad/manage/points/{userId}/adjustments")
    public AjaxResult adjust(@PathVariable long userId, @RequestBody Adjustment adjustment)
    {
        if (adjustment.delta() == 0 || adjustment.description() == null || adjustment.description().isBlank()
            || adjustment.description().length() > 200)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请填写积分变动和原因");
        lockUser(userId);
        long resultingBalance = balance(userId) + adjustment.delta();
        if (resultingBalance < 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "积分余额不足");
        jdbc.update("insert into cad_points_ledger (user_id, kind, delta, description) values (?, 'adjustment', ?, ?)",
            userId, adjustment.delta(), adjustment.description().strip());
        return AjaxResult.success(Map.of("balance", resultingBalance));
    }

    private long user(String key, String device)
    {
        Long userId = keys.authorizedUser(key, device);
        if (userId == null || userId <= 0) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        return userId;
    }

    private void lockUser(long userId)
    {
        if (jdbc.queryForList("select user_id from sys_user where user_id = ? and del_flag = '0' for update",
            Long.class, userId).isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "账号不存在");
    }

    private int streak(long userId, LocalDate date)
    {
        return jdbc.queryForList("select streak from cad_points_ledger where user_id = ? and checkin_date = ?",
            Integer.class, userId, Date.valueOf(date)).stream().findFirst().orElse(0);
    }

    private long balance(long userId)
    {
        return jdbc.queryForObject("select coalesce(sum(delta), 0) from cad_points_ledger where user_id = ?",
            Long.class, userId);
    }

    private List<Map<String, Object>> history(long userId, long balance)
    {
        List<Map<String, Object>> rows = jdbc.queryForList("""
            select id, kind, delta, description, created_at as createdAt from cad_points_ledger
            where user_id = ? order by id desc limit 30
            """, userId);
        long runningBalance = balance;
        for (Map<String, Object> row : rows)
        {
            row.put("balanceAfter", runningBalance);
            runningBalance -= ((Number) row.get("delta")).longValue();
        }
        return rows;
    }

    private Map<String, Object> status(long userId, LocalDate today, long balance)
    {
        int current = streak(userId, today);
        int days = current > 0 ? current : streak(userId, today.minusDays(1));
        return Map.of("date", today.toString(), "checkedIn", current > 0, "streak", days, "balance", balance);
    }
}
