package com.ruoyi.web.controller.cad;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Pattern;
import javax.xml.stream.XMLStreamException;
import org.springframework.http.HttpStatus;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/** @author wwj */
record DrawingRuleSourceFile(String name, byte[] bytes, String sha256)
{
    static final int MAX_BYTES = 8 * 1024 * 1024;
    static final int PREVIEW_LIMIT = 2048;
    private static final Pattern PDF_TEXT = Pattern.compile("\\(([^()\\\\\\r\\n]{1,2048}+)\\)\\s*Tj\\b");

    static DrawingRuleSourceFile read(MultipartFile file)
    {
        if (file == null || file.isEmpty()) throw invalid();
        String name = file.getOriginalFilename();
        if (!validName(name)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请使用不含路径的有效文件名");
        if (file.getSize() > MAX_BYTES) throw tooLarge();
        byte[] bytes;
        try (var stream = file.getInputStream()) {
            bytes = stream.readNBytes(MAX_BYTES + 1);
        } catch (IOException failure) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "资料读取失败，请重新选择文件");
        }
        if (bytes.length > MAX_BYTES) throw tooLarge();
        if (bytes.length == 0 || bytes.length != file.getSize() || !matches(extension(name), bytes)) throw invalid();
        return new DrawingRuleSourceFile(name, bytes, SkillPackages.sha256(bytes));
    }

    private static boolean validName(String name)
    {
        return name != null && name.length() <= 255 && name.equals(name.strip()) && name.lastIndexOf('.') > 0
            && name.chars().noneMatch(c -> Character.isISOControl(c) || Character.getType(c) == Character.FORMAT
                || "\\/:*?\"<>|".indexOf(c) >= 0);
    }

    private static String extension(String name)
    {
        return name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
    }

    private static boolean matches(String extension, byte[] bytes)
    {
        String header = new String(bytes, 0, Math.min(bytes.length, 4096), StandardCharsets.UTF_8);
        return switch (extension) {
            case "dwg" -> bytes.length > 6 && header.substring(0, 6).matches("AC10[0-9]{2}");
            case "dxf" -> dxfHeader(header);
            case "pdf" -> bytes.length > 8 && header.substring(0, 8).matches("%PDF-[12]\\.[0-9]");
            case "doc", "docx", "xls", "xlsx" -> DrawingRuleSourceOffice.matches(extension, bytes);
            default -> false;
        };
    }

    private static boolean dxfHeader(String header)
    {
        if (header.startsWith("AutoCAD Binary DXF\r\n\u001a\u0000")) return true;
        var lines = header.replace("\ufeff", "").stripLeading().lines().map(String::strip).iterator();
        while (lines.hasNext()) {
            String code = lines.next();
            if (!lines.hasNext()) return false;
            String value = lines.next();
            if (code.equals("999")) continue;
            return code.equals("0") && value.equalsIgnoreCase("SECTION") && lines.hasNext()
                && lines.next().equals("2") && lines.hasNext() && !lines.next().isEmpty();
        }
        return false;
    }

    void verify()
    {
        if (!validName(name) || bytes == null || bytes.length == 0 || bytes.length > MAX_BYTES
            || !SkillPackages.sha256(bytes).equals(sha256))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "资料原件缺失或校验失败");
    }

    String preview()
    {
        // 格式校验与正文提取分开。无法可靠读取文字时保留原件，允许再次解析。
        try {
            String text = switch (extension(name)) {
                case "dxf" -> dxfText();
                case "pdf" -> pdfText();
                case "doc", "docx", "xls", "xlsx" -> DrawingRuleSourceOffice.text(extension(name), bytes);
                default -> "";
            };
            text = text.replaceAll("[\\p{Cc}&&[^\\n\\r\\t]]", "").strip();
            if (text.isEmpty()) return null;
            if (text.length() <= PREVIEW_LIMIT) return text;
            int end = Character.isHighSurrogate(text.charAt(PREVIEW_LIMIT - 1)) ? PREVIEW_LIMIT - 1 : PREVIEW_LIMIT;
            return text.substring(0, end);
        } catch (IOException | XMLStreamException | RuntimeException unreadable) {
            return null;
        }
    }

    private String dxfText() throws IOException
    {
        String header = new String(bytes, 0, Math.min(bytes.length, 4096), StandardCharsets.US_ASCII);
        if (header.startsWith("AutoCAD Binary DXF")) return "";
        Charset charset = header.contains("ANSI_936") && !header.matches("(?s).*AC10(?:2[1-9]|[3-9]\\d).*")
            ? Charset.forName("GBK") : StandardCharsets.UTF_8;
        var result = new StringBuilder();
        try (var input = new BufferedReader(new InputStreamReader(new ByteArrayInputStream(bytes), charset))) {
            String code;
            String entity = "";
            while (result.length() < PREVIEW_LIMIT && (code = input.readLine()) != null) {
                if (code.isBlank()) continue;
                String value = input.readLine();
                if (value == null) break;
                code = code.replace("\ufeff", "").strip();
                if ("0".equals(code)) entity = value.strip().toUpperCase(Locale.ROOT);
                if (value.isBlank() || value.contains("\ufffd")) continue;
                if ("MTEXT".equals(entity) && "3".equals(code)) result.append(value);
                if ("1".equals(code) && switch (entity) {
                    case "TEXT", "MTEXT", "ATTRIB", "ATTDEF", "DIMENSION" -> true;
                    default -> false;
                }) result.append(value).append('\n');
            }
        }
        return result.toString();
    }

    private String pdfText()
    {
        // 只提取可直接识别的 PDF 字面量，避免将压缩流或自定义字体编码当成原文。
        var input = new String(bytes, 0, Math.min(bytes.length, 1024 * 1024), StandardCharsets.UTF_8);
        var matches = PDF_TEXT.matcher(input);
        var result = new StringBuilder();
        while (result.length() < PREVIEW_LIMIT && matches.find()) {
            String value = matches.group(1);
            if (!value.contains("\ufffd") && value.chars().noneMatch(Character::isISOControl))
                result.append(value).append('\n');
        }
        return result.toString();
    }

    private static ResponseStatusException tooLarge()
    {
        return new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "单文件最大 8 MiB");
    }

    private static ResponseStatusException invalid()
    {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "请上传非空且格式与扩展名一致的 DWG、DXF、PDF、Word 或 Excel 原件");
    }
}
