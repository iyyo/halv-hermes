package com.ruoyi.web.controller.cad;

import static org.junit.jupiter.api.Assertions.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.core.env.StandardEnvironment;

/** @author wwj */
class DesktopModelCopyTest
{
    @Test
    void validatesNamespacedModelKey()
    {
        try (var factory = jakarta.validation.Validation.buildDefaultValidatorFactory())
        {
            var validator = factory.getValidator();
            var input = new DesktopModelController.ModelInput("deepseek/V4.1-Flash", "DeepSeek", "deepseek-flash",
                true, "https://example.test/v1/chat/completions", "", true);
            assertTrue(validator.validate(input).isEmpty());
            for (String key : new String[] { "", "/model", "model name", "model?name", "a".repeat(121) })
            {
                assertFalse(validator.validate(new DesktopModelController.ModelInput(key, "Model", "upstream",
                    true, "", "", null)).isEmpty(), key);
            }
        }
    }

    @Test
    void copiesStoredCredentialAndRequiresNewCredentialWhenEndpointChanges()
    {
        var db = new EmbeddedDatabaseBuilder().setType(EmbeddedDatabaseType.H2)
            .setName("model-copy;MODE=MySQL").build();
        try
        {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute("""
                create table cad_desktop_model(id bigint auto_increment primary key,
                model_key varchar(120) unique, display_name varchar(120), upstream_model varchar(200),
                enabled boolean, upstream_url varchar(2048), upstream_key blob, supports_images boolean default false)
                """);
            byte[] secret = { 1, 2, 3 };
            String url = "https://example.test/v1/chat/completions";
            jdbc.update("insert into cad_desktop_model values (1, 'source', 'Source', 'upstream', true, ?, ?, true)", url, secret);
            var controller = new DesktopModelController(jdbc, null, null, new StandardEnvironment());
            var input = new DesktopModelController.ModelInput("copy", "Copy", "upstream", true, url, "", true);
            assertEquals(200, controller.copy(1, input).get("code"));
            assertArrayEquals(secret, jdbc.queryForObject("select upstream_key from cad_desktop_model where model_key = 'copy'", byte[].class));
            assertTrue(jdbc.queryForObject("select supports_images from cad_desktop_model where model_key = 'copy'", Boolean.class));
            var models = (java.util.List<?>) controller.list().get("data");
            assertTrue(((DesktopModelController.ManagedModel) models.get(1)).supportsImages());
            assertEquals(500, controller.copy(1, input).get("code"));
            var changed = new DesktopModelController.ModelInput("changed", "Changed", "upstream", true,
                "https://other.test/v1/chat/completions", "", false);
            assertEquals(500, controller.copy(1, changed).get("code"));
            assertEquals(500, controller.copy(99, input).get("code"));
            assertEquals(2, jdbc.queryForObject("select count(*) from cad_desktop_model", Integer.class));
            var textOnly = new DesktopModelController.ModelInput("copy", "Copy", "upstream", true, url, "", null);
            assertEquals(200, controller.update(2, textOnly).get("code"));
            assertFalse(jdbc.queryForObject("select supports_images from cad_desktop_model where model_key = 'copy'", Boolean.class));
        }
        finally { db.shutdown(); }
    }
}
