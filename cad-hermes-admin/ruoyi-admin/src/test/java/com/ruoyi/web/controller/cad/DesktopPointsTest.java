package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Date;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabase;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
class DesktopPointsTest
{
    @Test
    void concurrentDevicesAwardSeventhDayOnceAndOnlySeeOwnUsage() throws Exception
    {
        var db = testDatabase();
        var executor = Executors.newFixedThreadPool(2);
        try
        {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_points.sql")));
            jdbc.execute("create table sys_user(user_id bigint primary key, del_flag char(1))");
            jdbc.execute("create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
            jdbc.execute("create table cad_desktop_chat_turn(user_id bigint)");
            jdbc.execute("create table cad_skill_usage(user_id bigint)");
            jdbc.execute("create table cad_desktop_drawing_archive(user_id bigint)");
            jdbc.update("insert into sys_user values (7, '0'), (8, '0')");
            jdbc.update("insert into cad_desktop_chat_turn values (7), (8), (8)");
            jdbc.update("insert into cad_skill_usage values (7), (7), (8)");
            jdbc.update("insert into cad_desktop_drawing_archive values (8)");
            String first = "cad_" + "a".repeat(43);
            String second = "cad_" + "b".repeat(43);
            String device = "c".repeat(64);
            String otherDevice = "d".repeat(64);
            jdbc.update("insert into cad_desktop_key values (7, ?, ?, false, null), (7, ?, ?, false, null)",
                DesktopKeys.digest(first), device, DesktopKeys.digest(second), otherDevice);
            LocalDate yesterday = LocalDate.of(2026, 12, 23);
            jdbc.update("insert into cad_points_ledger(user_id, kind, delta, checkin_date, streak, description) values (7, 'checkin', 5, ?, 6, '签到'), (8, 'adjustment', 999, null, null, '调分')",
                Date.valueOf(yesterday));
            var keys = new DesktopKeys(jdbc, null);
            var controller = transactionalController(db, jdbc, keys, "2026-12-24T15:59:59Z");
            var a = executor.submit(() -> controller.checkin(first, device));
            var b = executor.submit(() -> controller.checkin(second, otherDevice));
            for (var result : List.of(a, b))
            {
                var status = (Map<?, ?>) result.get(10, TimeUnit.SECONDS).get("data");
                assertEquals(7, status.get("streak"));
                assertEquals(15L, status.get("balance"));
            }
            var usage = (Map<?, ?>) controller.usage(first, device).get("data");
            assertEquals(1L, usage.get("chatTurns"));
            assertEquals(2L, usage.get("skillInvocations"));
            assertEquals(0L, usage.get("drawingArchives"));
            var history = (List<?>) usage.get("pointsHistory");
            assertEquals(2, history.size());
            assertEquals(15L, ((Map<?, ?>) history.get(0)).get("balanceAfter"));
            assertEquals(5L, ((Map<?, ?>) history.get(1)).get("balanceAfter"));
            assertThrows(ResponseStatusException.class, () -> controller.usage(first, otherDevice));
            assertThrows(ResponseStatusException.class, () ->
                controller.adjust(7, new DesktopPointsController.Adjustment(-16, "扣回")));
            controller.adjust(7, new DesktopPointsController.Adjustment(-15, "扣回"));
            assertEquals(0L, jdbc.queryForObject("select sum(delta) from cad_points_ledger where user_id = 7", Long.class));

            var midnight = transactionalController(db, jdbc, keys, "2026-12-24T16:00:00Z");
            var nextDay = (Map<?, ?>) midnight.checkin(first, device).get("data");
            assertEquals("2026-12-25", nextDay.get("date"));
            assertEquals(8, nextDay.get("streak"));
            assertEquals(5L, nextDay.get("balance"));

            var afterGap = transactionalController(db, jdbc, keys, "2026-12-26T16:00:00Z");
            var reset = (Map<?, ?>) afterGap.checkin(first, device).get("data");
            assertEquals("2026-12-27", reset.get("date"));
            assertEquals(1, reset.get("streak"));
            assertEquals(10L, reset.get("balance"));
        }
        finally
        {
            executor.shutdownNow();
            if (db instanceof EmbeddedDatabase embedded) embedded.shutdown();
        }
    }

    private static DesktopPointsController transactionalController(DataSource db, JdbcTemplate jdbc,
        DesktopKeys keys, String instant)
    {
        var clock = Clock.fixed(Instant.parse(instant), ZoneOffset.UTC);
        var proxy = new ProxyFactory(new DesktopPointsController(jdbc, keys, clock));
        proxy.setProxyTargetClass(true);
        proxy.addAdvice(new TransactionInterceptor(new DataSourceTransactionManager(db),
            new AnnotationTransactionAttributeSource()));
        return (DesktopPointsController) proxy.getProxy();
    }

    private static DataSource testDatabase()
    {
        String url = System.getenv("CAD_POINTS_TEST_MYSQL_URL");
        if (url == null)
        {
            return new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
                .setName("desktop-points;MODE=MySQL;DATABASE_TO_LOWER=TRUE").build();
        }
        if (!url.matches("jdbc:mysql://127\\.0\\.0\\.1:[0-9]+/cad_points_verify_[A-Za-z0-9_]+"))
            throw new IllegalArgumentException("A dedicated loopback CAD points test database is required");
        return new DriverManagerDataSource(url, System.getenv("CAD_POINTS_TEST_MYSQL_USER"),
            System.getenv("CAD_POINTS_TEST_MYSQL_PASSWORD"));
    }
}
