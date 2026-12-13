package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;

/** @author wwj */
class SkillReleasesTest
{
    @Test
    void uploadedVersionRequiresPublicationAndStopsServingAfterWithdrawal() throws Exception
    {
        var database = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("skill-releases;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(database);
            jdbc.execute(java.nio.file.Files.readString(java.nio.file.Path.of("../sql/cad_hermes_skill_releases.sql")));
            var releases = new SkillReleases(jdbc);
            String version = "1.3.0";
            byte[] artifact = wheel(version);
            assertThrows(IllegalArgumentException.class, () ->
                releases.upload(version, SkillReleases.filename(version), new ByteArrayInputStream(new byte[] { 1 })));
            assertTrue(releases.upload(version, SkillReleases.filename(version), new ByteArrayInputStream(artifact)));
            assertFalse(releases.upload(version, SkillReleases.filename(version), new ByteArrayInputStream(artifact)));
            assertEquals(1, releases.list(false).size());
            assertTrue(releases.list(true).isEmpty());
            assertTrue(releases.artifact(version).isEmpty());
            assertTrue(releases.setOnline(version, true));
            assertEquals(version, releases.list(true).get(0).version());
            assertArrayEquals(artifact, releases.artifact(version).orElseThrow());
            String next = "1.4.0";
            assertTrue(releases.upload(next, SkillReleases.filename(next), new ByteArrayInputStream(wheel(next))));
            assertFalse(releases.setOnline("9.9.9", true));
            assertEquals(version, releases.list(true).get(0).version());
            assertTrue(releases.setOnline(next, true));
            assertEquals(java.util.List.of(next), releases.list(true).stream().map(SkillReleases.Release::version).toList());
            assertTrue(releases.artifact(version).isEmpty());
            assertTrue(releases.setOnline(next, false));
            assertTrue(releases.list(true).isEmpty());
        }
        finally
        {
            database.shutdown();
        }
    }

    private static byte[] wheel(String version) throws Exception
    {
        var bytes = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(bytes))
        {
            for (String name : new String[] { "METADATA", "WHEEL" })
            {
                zip.putNextEntry(new ZipEntry("omnicad_skill-" + version + ".dist-info/" + name));
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }
}
