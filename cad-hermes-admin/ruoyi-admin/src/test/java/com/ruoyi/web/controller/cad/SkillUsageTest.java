package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;

/** @author wwj */
class SkillUsageTest
{
    @Test
    void recordsAuthenticatedUserAndVersionOncePerEvent() throws Exception
    {
        var db = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("skill-usage;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute(Files.readString(Path.of("../sql/cad_hermes_skill_releases.sql")));
            jdbc.execute("create table sys_user(user_id bigint primary key, user_name varchar(100))");
            jdbc.execute("create table cad_desktop_key(user_id bigint, key_digest varchar(64), device_fingerprint varchar(64), revoked boolean, expires_at timestamp)");
            jdbc.update("insert into sys_user values (7, 'tester')");
            String key = "cad_" + "a".repeat(43);
            String device = "b".repeat(64);
            jdbc.update("insert into cad_desktop_key values (?, ?, ?, false, null)", 7, DesktopKeys.digest(key), device);
            String manifest = "{\"schemaVersion\":1,\"skillId\":\"generic\",\"version\":\"1.0.0\","
                + "\"name\":\"Generic\",\"description\":\"Test\",\"minClientVersion\":\"0.0.1\","
                + "\"entry\":\"SKILL.md\",\"runtime\":{\"kind\":\"instructions\",\"tools\":[]}}";
            jdbc.update("insert into cad_skill_package values ('generic', '1.0.0', ?, ?, ?, ?, current_timestamp)",
                manifest, "c".repeat(64), new byte[] { 1 }, new byte[] { 1 });
            var keys = new DesktopKeys(jdbc, null);
            var packages = new SkillPackages(jdbc);
            assertTrue(packages.availability("generic", "1.0.0", true));
            var groups = new SkillGroups(jdbc, packages);
            int revision = groups.save("drawing", new SkillGroups.Definition("Drawing", "Read a drawing", java.util.List.of(),
                java.util.List.of(), true, 1, java.util.List.of(new SkillGroups.Member("generic", "1.0.0", "Read drawings", true))), "tester");
            assertTrue(groups.publish("drawing", revision));
            var controller = new SkillUsageController(jdbc, keys, groups);
            var event = new SkillUsageController.Invocation("12345678-1234-1234-1234-123456789012", "generic", "1.0.0",
                null, null, null, null);
            assertEquals(401, controller.report(null, device, event).getStatusCode().value());
            assertEquals(204, controller.report(key, device, event).getStatusCode().value());
            controller.report(key, device, event);
            assertEquals(1, jdbc.queryForObject("select count(*) from cad_skill_usage", Integer.class));
            assertEquals(7, jdbc.queryForObject("select user_id from cad_skill_usage", Integer.class));
            var routed = new SkillUsageController.Invocation("22345678-1234-1234-1234-123456789012", "generic", "1.0.0",
                "drawing", revision, groups.catalog().catalogRevision(), "semantic");
            assertEquals(204, controller.report(key, device, routed).getStatusCode().value());
            assertEquals(1, jdbc.queryForObject("select count(*) from cad_skill_route_usage", Integer.class));
            assertEquals(400, controller.report(key, device, new SkillUsageController.Invocation(
                "32345678-1234-1234-1234-123456789012", "generic", "1.0.0", "drawing", revision,
                "catalog-aaaaaaaaaaaaaaaaaaaaaaaa", "manual")).getStatusCode().value());
            assertEquals(400, controller.report(key, device, new SkillUsageController.Invocation(
                "42345678-1234-1234-1234-123456789012", "generic", "1.0.0", "drawing", revision,
                "catalog-aaaaaaaaaaaaaaaaaaaaaaaa", "semantic")).getStatusCode().value());
            var result = controller.list("generic", "1.0.0", "tester", 1, 10);
            assertTrue(result.toString().contains("tester"));
            assertTrue(result.toString().contains("1.0.0"));
            assertTrue(result.toString().contains("drawing"));
        }
        finally { db.shutdown(); }
    }
}
