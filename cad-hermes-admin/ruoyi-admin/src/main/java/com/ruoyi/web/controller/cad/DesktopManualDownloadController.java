package com.ruoyi.web.controller.cad;

import com.ruoyi.common.core.domain.AjaxResult;
import java.net.URI;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Lists the manual Windows package configured for this deployment. */
@RestController
public class DesktopManualDownloadController
{
    private final List<ManualDownload> downloads;

    public DesktopManualDownloadController(
        @Value("${cad.manual-download.version:}") String version,
        @Value("${cad.manual-download.url:}") String url,
        @Value("${cad.manual-download.sha256:}") String sha256,
        @Value("${cad.manual-download.size-bytes:0}") long sizeBytes)
    {
        if (version.isEmpty() && url.isEmpty() && sha256.isEmpty() && sizeBytes == 0)
        {
            downloads = List.of();
            return;
        }
        URI uri = URI.create(url);
        if (version.isBlank()
            || !List.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
            || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
            || !uri.getPath().toLowerCase(java.util.Locale.ROOT).endsWith(".exe")
            || !sha256.matches("[0-9a-fA-F]{64}") || sizeBytes <= 0)
        {
            throw new IllegalArgumentException("Invalid CAD manual Windows download configuration");
        }
        downloads = List.of(new ManualDownload(version, url, sha256, sizeBytes, false));
    }

    @PreAuthorize("@ss.hasRole('admin')")
    @GetMapping("/cad/manage/manual-downloads")
    public AjaxResult list()
    {
        return AjaxResult.success(downloads);
    }

    public record ManualDownload(String version, String url, String sha256, long sizeBytes, boolean signed) { }
}
