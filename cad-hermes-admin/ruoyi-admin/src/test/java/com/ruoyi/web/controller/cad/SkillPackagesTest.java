package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;

/** @author wwj */
class SkillPackagesTest
{
    @Test
    void acceptsArchivesLargerThanEightMiB() throws Exception
    {
        var bytes = new ByteArrayOutputStream();
        byte[] resource = new byte[9 * 1024 * 1024];
        new java.util.Random(42).nextBytes(resource);
        try (var output = new ZipOutputStream(bytes))
        {
            output.putNextEntry(new ZipEntry("SKILL.md"));
            output.write("# Large skill".getBytes(StandardCharsets.UTF_8));
            output.closeEntry();
            output.putNextEntry(new ZipEntry("resources/data.bin"));
            output.write(resource);
            output.closeEntry();
        }
        assertTrue(bytes.size() > 8 * 1024 * 1024);
        var archive = SkillZip.read(bytes.toByteArray());
        assertEquals(1, archive.candidates().size());
        assertArrayEquals(resource, archive.files().get("resources/data.bin"));
    }

    @Test
    void importsMultipleSkillsAndPublishesVersionsIndependently() throws Exception
    {
        var db = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("skill-packages;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(db);
            for (String sql : Files.readString(Path.of("../sql/cad_hermes_skill_releases.sql")).split(";"))
            {
                if (!sql.isBlank()) jdbc.execute(sql);
            }
            var service = new SkillPackages(jdbc);
            String first = "repo-main/skills/first/SKILL.md";
            String second = "repo-main/skills/second/SKILL.md";
            byte[] zip = zip(Map.of(first, "---\nname: First\ndescription: Test\n---\n# First",
                second, "# Second", "repo-main/skills/first/run.py", "print(1)",
                "repo-main/skills/first/references/example.md", "Example"));
            assertEquals(2, SkillZip.read(zip).candidates().size());
            assertEquals(1, SkillZip.read(zip).candidates().stream().filter(row -> row.entry().equals(first))
                .findFirst().orElseThrow().scripts().size());
            service.importZip(zip, List.of(selection(first, "first", "1.0.0"), selection(second, "second", "1.0.0")));
            assertEquals(2, service.list(false).size());
            assertNull(service.download("first", "1.0.0"));
            assertTrue(service.availability("first", "1.0.0", true));
            assertTrue(service.availability("second", "1.0.0", true));
            byte[] firstPackage = service.download("first", "1.0.0");
            var names = new HashSet<String>();
            try (var output = new ZipInputStream(new ByteArrayInputStream(firstPackage)))
            {
                for (var entry = output.getNextEntry(); entry != null; entry = output.getNextEntry())
                    names.add(entry.getName());
            }
            assertEquals(java.util.Set.of("SKILL.md", "skill.json", "references/example.md"), names);
            service.importZip(zip, List.of(selection(first, "first", "1.1.0")));
            assertTrue(service.availability("first", "1.1.0", true));
            assertNull(service.download("first", "1.0.0"));
            assertNotNull(service.download("second", "1.0.0"));
            assertTrue(service.availability("first", "1.1.0", false));
            assertEquals(1, service.list(true).size());

            var omni = Path.of("../../cad-hermes/skills/omnicad-drafting");
            byte[] omniZip = zip(Map.of("SKILL.md", Files.readString(omni.resolve("SKILL.md")),
                "skill.json", Files.readString(omni.resolve("skill.json"))));
            var manifest = SkillZip.read(omniZip).candidates().get(0).manifest();
            service.importZip(omniZip, List.of(new SkillPackages.Selection("SKILL.md", manifest.skillId(),
                manifest.version(), manifest.name(), manifest.minClientVersion(), manifest.runtime().tools())));
            assertTrue(service.availability(manifest.skillId(), manifest.version(), true));
            assertNotNull(service.download(manifest.skillId(), manifest.version()));

            var modeling = Path.of("../../cad-hermes/skills/parametric-modeling");
            byte[] modelingZip = zip(Map.of("SKILL.md", Files.readString(modeling.resolve("SKILL.md")),
                "skill.json", Files.readString(modeling.resolve("skill.json"))));
            var model = SkillZip.read(modelingZip).candidates().get(0).manifest();
            assertEquals("三维建模", model.name());
            assertEquals(List.of("halv_parametric_modeling"), model.runtime().tools());
            service.importZip(modelingZip, List.of(new SkillPackages.Selection("SKILL.md", model.skillId(),
                model.version(), model.name(), model.minClientVersion(), model.runtime().tools())));
            var controller = new SkillPackageController(service, new SkillGroups(jdbc, service), new DesktopKeys(jdbc, null) {
                @Override
                public boolean accepts(String key, String device)
                {
                    return "modeling-test-key".equals(key) && "modeling-test-device".equals(device);
                }
            });
            String id = model.skillId();
            String version = model.version();
            String key = "modeling-test-key";
            String device = "modeling-test-device";
            assertEquals(401, controller.catalog(null, device).getStatusCode().value());
            assertEquals(404, controller.download(id, version, key, device).getStatusCode().value());
            assertEquals(200, controller.availability(id, version, Map.of("online", true)).get("code"));
            assertEquals(200, controller.catalog(key, device).getStatusCode().value());
            assertTrue(service.list(true).stream().anyMatch(row -> row.manifest().equals(model)));
            assertEquals(200, controller.download(id, version, key, device).getStatusCode().value());
            assertEquals(200, controller.availability(id, version, Map.of("online", false)).get("code"));
            assertFalse(service.list(true).stream().anyMatch(row -> row.manifest().skillId().equals(id)));
            assertEquals(404, controller.download(id, version, key, device).getStatusCode().value());
        }
        finally
        {
            db.shutdown();
        }
    }

    @Test
    void decodesGbkEntryNamesAndRequiresUtf8Markdown() throws Exception
    {
        var bytes = new ByteArrayOutputStream();
        String entry = "\u56fe\u7247\u8f6cCADskill\uff08\u53ea\u6709\u56fe\u7247\u65f6\u7528\uff09/SKILL.md";
        try (var archive = new ZipOutputStream(bytes, java.nio.charset.Charset.forName("GBK")))
        {
            archive.putNextEntry(new ZipEntry(entry));
            archive.write("---\nname: cad\ndescription: \u4e2d\u6587\u8bf4\u660e\n---".getBytes(StandardCharsets.UTF_8));
            archive.closeEntry();
        }
        var candidate = SkillZip.read(bytes.toByteArray()).candidates().get(0);
        assertEquals(entry, candidate.entry());
        assertEquals("\u4e2d\u6587\u8bf4\u660e", candidate.description());

        bytes.reset();
        try (var archive = new ZipOutputStream(bytes))
        {
            archive.putNextEntry(new ZipEntry("SKILL.md"));
            archive.write(0xff);
            archive.closeEntry();
        }
        assertTrue(assertThrows(IllegalArgumentException.class, () -> SkillZip.read(bytes.toByteArray()))
            .getMessage().contains("SKILL.md 必须使用 UTF-8"));
    }

    @Test
    void rejectsTraversal() throws Exception
    {
        byte[] zip = zip(Map.of("repo/../SKILL.md", "test"));
        assertThrows(IllegalArgumentException.class, () -> SkillZip.read(zip));
    }

    private static SkillPackages.Selection selection(String entry, String id, String version)
    {
        return new SkillPackages.Selection(entry, id, version, id, "0.2.3-alpha.4", List.of());
    }

    private static byte[] zip(Map<String, String> files) throws Exception
    {
        var bytes = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(bytes))
        {
            for (var file : files.entrySet())
            {
                zip.putNextEntry(new ZipEntry(file.getKey()));
                zip.write(file.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }
}
