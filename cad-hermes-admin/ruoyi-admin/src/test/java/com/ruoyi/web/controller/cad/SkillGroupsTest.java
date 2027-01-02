package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;

/** @author wwj */
class SkillGroupsTest
{
    @Test
    void publishesImmutableSkillRoutesAndReturnsOnlyPublishedPackageVersions() throws Exception
    {
        var db = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("skill-groups;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(db);
            String sql = Files.readString(Path.of("../sql/cad_hermes_skill_releases.sql"));
            for (String statement : sql.split(";")) if (!statement.isBlank()) jdbc.execute(statement);
            var packages = new SkillPackages(jdbc);
            var groups = new SkillGroups(jdbc, packages);
            assertEquals(6, groups.list().size());

            String manifest = "{\"schemaVersion\":1,\"skillId\":\"read-cad\",\"version\":\"1.0.0\","
                + "\"name\":\"读取 CAD\",\"description\":\"读取 CAD 尺寸\",\"minClientVersion\":\"0.0.1\","
                + "\"entry\":\"SKILL.md\",\"runtime\":{\"kind\":\"host-tool\","
                + "\"tools\":[\"halv_read_cad_pdf\"]}}";
            jdbc.update("insert into cad_skill_package(skill_id, version, manifest, sha256, artifact, original_zip) "
                + "values (?, ?, ?, ?, ?, ?)", "read-cad", "1.0.0", manifest, "a".repeat(64), new byte[] { 1 }, new byte[] { 1 });
            assertTrue(packages.availability("read-cad", "1.0.0", true));
            int revision = groups.save("engineering-drawing", new SkillGroups.Definition("工程制图", "读取并分析已有工程图",
                List.of("检查图层和尺寸"), List.of("只比较产品规格"), true, 2,
                List.of(new SkillGroups.Member("read-cad", "1.0.0", "只读检查工程图尺寸", true))), "tester");
            assertEquals(2, revision);
            assertThrows(IllegalArgumentException.class, () -> groups.publish("engineering-drawing", 1));
            assertTrue(groups.publish("engineering-drawing", revision));
            SkillGroups.Catalog catalog = groups.catalog();
            SkillGroups.CatalogGroup published = catalog.groups().stream()
                .filter(group -> group.groupId().equals("engineering-drawing")).findFirst().orElseThrow();
            assertEquals(revision, published.revision());
            assertEquals("read-cad", published.members().get(0).skillId());
            assertTrue(published.automaticRouting());
            assertNotNull(groups.load("engineering-drawing", 1));
            jdbc.update("insert into cad_skill_package(skill_id, version, manifest, sha256, artifact, original_zip) "
                + "values (?, ?, ?, ?, ?, ?)", "read-cad", "1.1.0", manifest.replace("1.0.0", "1.1.0"),
                "b".repeat(64), new byte[] { 2 }, new byte[] { 2 });
            assertTrue(packages.availability("read-cad", "1.1.0", true));
            assertFalse(packages.availableRelease("read-cad", "1.0.0").online());
            assertTrue(packages.wasPublished("read-cad", "1.0.0"));
            assertTrue(groups.packageInPublishedCatalog("read-cad", "1.0.0"));
            var keys = new DesktopKeys(jdbc, null)
            {
                @Override public boolean accepts(String key, String device)
                { return "test-key".equals(key) && "test-device".equals(device); }
            };
            var controller = new SkillPackageController(packages, groups, keys);
            assertArrayEquals(new byte[] { 1 }, controller.download("read-cad", "1.0.0", "test-key", "test-device").getBody());
            int updated = groups.save("engineering-drawing", new SkillGroups.Definition("工程制图新版", "仅用于回归测试",
                List.of(), List.of(), false, 2,
                List.of(new SkillGroups.Member("read-cad", "1.0.0", "读取图纸尺寸", false))), "tester");
            assertTrue(groups.publish("engineering-drawing", updated));
            assertEquals(revision, controller.rollbackSkillGroup("engineering-drawing", revision).get("data"));
            var rolledBack = groups.list().stream().filter(group -> group.groupId().equals("engineering-drawing"))
                .findFirst().orElseThrow();
            assertEquals(updated, rolledBack.latestRevision());
            assertEquals(revision, rolledBack.publishedRevision());
            assertEquals("工程制图", groups.catalog().groups().stream()
                .filter(group -> group.groupId().equals("engineering-drawing")).findFirst().orElseThrow().name());
            assertTrue(packages.availability("read-cad", "1.0.0", false));
            assertFalse(groups.packageInPublishedCatalog("read-cad", "1.0.0"));
            assertEquals(404, controller.download("read-cad", "1.0.0", "test-key", "test-device").getStatusCode().value());
            assertTrue(packages.availability("read-cad", "1.0.0", true));
            assertTrue(groups.withdraw("engineering-drawing"));
            assertFalse(groups.packageInPublishedCatalog("read-cad", "1.0.0"));
            assertFalse(groups.withdraw("engineering-drawing"));
            assertTrue(groups.catalog().groups().stream().noneMatch(group -> group.groupId().equals("engineering-drawing")));
        }
        finally { db.shutdown(); }
    }

    @Test
    void rejectsAutomaticRoutingWithoutAnEnabledMember()
    {
        var db = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("skill-groups-invalid;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute("create table cad_skill_group(group_id varchar(64) primary key, latest_revision int not null, published_revision int null)");
            jdbc.execute("create table cad_skill_group_revision(group_id varchar(64), revision int, definition text, created_by varchar(64), "
                + "created_at timestamp default current_timestamp, primary key(group_id, revision), foreign key(group_id) references cad_skill_group(group_id))");
            var groups = new SkillGroups(jdbc, new SkillPackages(jdbc));
            groups.save("unavailable", new SkillGroups.Definition("无可用技能", "测试路由", List.of(), List.of(), true, 1, List.of()), "tester");
            assertThrows(IllegalArgumentException.class, () -> groups.publish("unavailable", 1));
        }
        finally { db.shutdown(); }
    }
}
