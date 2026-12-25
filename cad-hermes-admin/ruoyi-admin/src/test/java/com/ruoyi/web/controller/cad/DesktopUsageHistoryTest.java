package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.web.server.ResponseStatusException;
import com.ruoyi.common.core.domain.AjaxResult;

/** @author wwj */
class DesktopUsageHistoryTest
{
    @Test
    void datesPagesDetailsAndBalancesAreScopedToTheAuthenticatedAccount()
    {
        var db = new EmbeddedDatabaseBuilder().generateUniqueName(true).setType(EmbeddedDatabaseType.H2).build();
        try {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute("create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
            jdbc.execute("create table cad_desktop_chat_turn(id bigint, user_id bigint, question varchar(280), answer varchar(280), model varchar(32), status varchar(16), duration_ms bigint, created_at timestamp)");
            jdbc.execute("create table cad_skill_usage(event_id varchar(36), user_id bigint, skill_id varchar(64), version varchar(32), used_at timestamp)");
            jdbc.execute("create table cad_skill_package(skill_id varchar(64), version varchar(32), manifest varchar(1000))");
            jdbc.execute("create table cad_desktop_drawing_archive(id varchar(36), user_id bigint, name varchar(255), pdf blob, created_at timestamp)");
            jdbc.execute("create table cad_points_ledger(id bigint, user_id bigint, checkin_date date, description varchar(255), delta int, created_at timestamp)");
            String key = "cad_" + "a".repeat(43);
            String device = "c".repeat(64);
            jdbc.update("insert into cad_desktop_key values (7, ?, ?, false, null)", DesktopKeys.digest(key), device);
            jdbc.update("""
                insert into cad_desktop_chat_turn values
                  (1, 7, 'question', 'answer', 'cad', 'completed', 1250, timestamp '2026-12-25 00:00:00'),
                  (2, 7, 'second', '', 'cad', 'completed', 1000, timestamp '2026-12-25 00:00:00'),
                  (3, 7, 'tomorrow', '', 'cad', 'completed', 1000, timestamp '2026-12-26 00:00:00'),
                  (4, 8, 'private', '', 'cad', 'completed', 1000, timestamp '2026-12-25 00:00:00')
                """);
            jdbc.update("insert into cad_skill_usage values (?, 7, 'cad', '1.0.0', timestamp '2026-12-25 01:00:00')", "a".repeat(36));
            jdbc.update("""
                insert into cad_points_ledger values
                  (1, 7, date '2026-12-24', 'sign', 5, timestamp '2026-12-24 23:59:59'),
                  (2, 8, null, 'other', 99, timestamp '2026-12-25 05:00:00'),
                  (3, 7, null, 'adjust', -2, timestamp '2026-12-25 05:00:00')
                """);
            var controller = new DesktopUsageHistoryController(jdbc, new DesktopKeys(jdbc, null));
            LocalDate date = LocalDate.of(2026, 12, 25);
            Map<?, ?> page = data(controller.events(key, device, date, "all", 2, null));
            assertEquals(2L, ((Map<?, ?>) page.get("counts")).get("chat"));
            assertEquals("skill", ((Map<?, ?>) ((List<?>) page.get("items")).get(0)).get("kind"));
            String cursor = (String) page.get("nextCursor");
            Map<?, ?> next = data(controller.events(key, device, date, "all", 2, cursor));
            assertEquals(1, ((List<?>) next.get("items")).size());
            assertEquals("1", ((Map<?, ?>) ((List<?>) next.get("items")).get(0)).get("id"));
            assertThrows(ResponseStatusException.class, () -> controller.events(key, device, date.plusDays(1), "all", 2, cursor));
            assertEquals("answer", data(controller.detail(key, device, "chat", "1")).get("answer"));
            assertEquals(HttpStatus.NOT_FOUND, assertThrows(ResponseStatusException.class,
                () -> controller.detail(key, device, "chat", "4")).getStatusCode());
            Map<?, ?> points = data(controller.points(key, device, date, 20, null));
            assertEquals(3L, ((Number) ((Map<?, ?>) ((List<?>) points.get("items")).get(0)).get("balanceAfter")).longValue());
            var days = (Collection<?>) data(controller.month(key, device, YearMonth.from(date))).get("days");
            assertTrue(days.stream().map(Map.class::cast).anyMatch(day ->
                "2026-12-24".equals(day.get("date")) && Boolean.TRUE.equals(day.get("checkedIn"))));
        } finally { db.shutdown(); }
    }

    private static Map<?, ?> data(AjaxResult result) { return (Map<?, ?>) result.get("data"); }
}
