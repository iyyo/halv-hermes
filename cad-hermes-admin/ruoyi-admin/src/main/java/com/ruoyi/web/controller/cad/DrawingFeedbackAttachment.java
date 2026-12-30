package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.annotation.JsonDeserialize;

/** @author wwj */
public record DrawingFeedbackAttachment(
    @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String name,
    @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String mime,
    @JsonDeserialize(using = DrawingFeedbackJson.Text.class) String base64)
{
    private static final int MAX_BYTES = 1024 * 1024;
    private static final int MAX_BASE64 = 4 * ((MAX_BYTES + 2) / 3);
    private static final int MAX_SIDE = 4096;
    private static final byte[] PNG_END = HexFormat.of().parseHex("0000000049454e44ae426082");
    private static final byte[] JPEG_END = HexFormat.of().parseHex("ffd9");

    @Override
    public String toString()
    {
        return "DrawingFeedbackAttachment[图片内容已省略]";
    }

    byte[] validatedBytes()
    {
        if (name == null || name.isBlank() || name.length() > 100 || !name.equals(name.strip())
            || name.equals(".") || name.equals("..")
            || name.chars().anyMatch(c -> Character.isISOControl(c) || "\\/:*?\"<>|".indexOf(c) >= 0))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "附件名称须为 1 至 100 个字符且不能包含路径");
        if (!"image/png".equals(mime) && !"image/jpeg".equals(mime)) throw invalidImage();
        if (base64 == null || base64.isEmpty() || base64.length() > MAX_BASE64 || base64.length() % 4 != 0)
            throw invalidImage();
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException malformed) {
            throw invalidImage();
        }
        byte[] end = "image/png".equals(mime) ? PNG_END : JPEG_END;
        if (bytes.length > MAX_BYTES || bytes.length <= end.length
            || !Arrays.equals(bytes, bytes.length - end.length, bytes.length, end, 0, end.length)) throw invalidImage();
        verifyImage(bytes);
        return bytes;
    }

    private void verifyImage(byte[] bytes)
    {
        try (var stream = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
            var readers = ImageIO.getImageReaders(stream);
            if (!readers.hasNext()) throw invalidImage();
            ImageReader reader = readers.next();
            try {
                String format = "image/png".equals(mime) ? "PNG" : "JPEG";
                if (!format.equalsIgnoreCase(reader.getFormatName())) throw invalidImage();
                reader.setInput(stream, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw invalidImage();
                // 先检查原图尺寸，再采样解码，避免为大图分配完整像素缓冲。
                var options = reader.getDefaultReadParam();
                options.setSourceSubsampling(8, 1, 0, 0);
                reader.addIIOReadWarningListener((source, warning) -> { throw invalidImage(); });
                reader.read(0, options);
            } finally {
                reader.dispose();
            }
        } catch (IOException | IllegalArgumentException | IndexOutOfBoundsException unreadable) {
            throw invalidImage();
        }
    }

    private static ResponseStatusException invalidImage()
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "请添加 1 MiB 以内、尺寸不超过 4096 × 4096 的 PNG 或 JPEG 图片");
    }
}
