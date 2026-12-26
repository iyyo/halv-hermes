package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.nio.file.Path;
import com.qiniu.common.QiniuException;
import com.qiniu.storage.Configuration;
import com.qiniu.storage.Region;
import com.qiniu.storage.UploadManager;
import com.qiniu.util.Auth;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Stores verified desktop attachments in the configured Qiniu bucket.
 * @author wwj
 */
@Component
public class DesktopAttachmentStorage
{
    private final String bucket;
    private final Auth auth;
    private final UploadManager uploads;

    public DesktopAttachmentStorage(
        @Value("${cad.desktop.attachments.qiniu.bucket:halv-cad}") String bucket,
        @Value("${cad.desktop.attachments.qiniu.access-key:}") String accessKey,
        @Value("${cad.desktop.attachments.qiniu.secret-key:}") String secretKey)
    {
        this.bucket = bucket;
        auth = accessKey.isBlank() || secretKey.isBlank() ? null : Auth.create(accessKey, secretKey);
        Configuration configuration = new Configuration(Region.huadong());
        configuration.useHttpsDomains = true;
        configuration.connectTimeout = 10;
        configuration.readTimeout = 120;
        configuration.writeTimeout = 120;
        uploads = new UploadManager(configuration);
    }

    boolean configured()
    {
        return auth != null && !bucket.isBlank();
    }

    void store(Path source, String objectKey) throws IOException
    {
        if (!configured()) throw new IOException("Qiniu attachment storage is not configured");
        try
        {
            var response = uploads.put(source.toFile(), objectKey, auth.uploadToken(bucket, objectKey, 600, null));
            try
            {
                if (!response.isOK()) throw new IOException("Qiniu attachment upload failed");
            }
            finally { response.close(); }
        }
        catch (QiniuException exception)
        {
            if (exception.response != null) exception.response.close();
            throw new IOException("Qiniu attachment upload failed");
        }
    }
}
