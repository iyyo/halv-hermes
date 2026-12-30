package com.ruoyi.web.controller.cad;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipInputStream;
import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;
import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.apache.poi.poifs.filesystem.POIFSFileSystem;
import org.apache.poi.ss.usermodel.DataFormatter;
import static com.ruoyi.web.controller.cad.DrawingRuleSourceFile.PREVIEW_LIMIT;

/** @author wwj */
final class DrawingRuleSourceOffice
{
    private static final String DOCUMENT = "word/document.xml";
    private static final String TYPES = "[Content_Types].xml";
    private static final String WORKBOOK = "xl/workbook.xml";
    private static final String STRINGS = "xl/sharedStrings.xml";
    private static final String SHEET = "xl/worksheets/sheet1.xml";
    private static final int MAX_PART = 2 * 1024 * 1024;
    private static final int MAX_EXPANDED = 32 * 1024 * 1024;

    static boolean matches(String extension, byte[] bytes)
    {
        try {
            if (extension.endsWith("x")) {
                var parts = parts(bytes, false);
                String main = extension.equals("docx") ? DOCUMENT : WORKBOOK;
                return parts.containsKey(TYPES) && parts.containsKey(main) && validType(parts.get(TYPES), main);
            }
            try (var fs = new POIFSFileSystem(new ByteArrayInputStream(bytes))) {
                var root = fs.getRoot();
                String stream = extension.equals("doc") ? "WordDocument" : root.hasEntry("Workbook") ? "Workbook" : "Book";
                try (var document = root.createDocumentInputStream(stream)) {
                    int signature = document.read() | (document.read() << 8);
                    if (extension.equals("doc")) return signature == 0xa5ec || signature == 0xa5dc;
                    return signature == 0x0809 || signature == 0x0409 || signature == 0x0209 || signature == 0x0009;
                }
            }
        } catch (IOException | XMLStreamException | RuntimeException malformed) {
            return false;
        }
    }

    private static boolean validType(byte[] types, String main) throws XMLStreamException
    {
        String kind = DOCUMENT.equals(main) ? "wordprocessingml.document" : "spreadsheetml.sheet";
        String mime = "application/vnd.openxmlformats-officedocument." + kind + ".main+xml";
        var reader = xml(types);
        try {
            while (reader.hasNext()) {
                reader.next();
                if (reader.isStartElement() && reader.getLocalName().equals("Override")
                    && ("/" + main).equals(reader.getAttributeValue(null, "PartName")))
                    return mime.equals(reader.getAttributeValue(null, "ContentType"));
            }
            return false;
        } finally {
            reader.close();
        }
    }

    // 限制 ZIP 实际展开量，不使用压缩包声明的大小，也不向文件系统解包。
    private static Map<String, byte[]> parts(byte[] bytes, boolean read) throws IOException
    {
        var result = new HashMap<String, byte[]>();
        int expanded = 0;
        int count = 0;
        byte[] buffer = new byte[8192];
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes))) {
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                if (++count > 2048) throw new IOException("资料包条目过多");
                String name = entry.getName();
                boolean extract = read ? DOCUMENT.equals(name) || STRINGS.equals(name) || SHEET.equals(name) : TYPES.equals(name);
                byte[] data = extract ? zip.readNBytes(MAX_PART + 1) : new byte[0];
                if (data.length > MAX_PART) throw new IOException("预览内容超限");
                expanded += data.length;
                if (expanded > MAX_EXPANDED) throw new IOException("资料包展开超限");
                int size;
                while ((size = zip.read(buffer)) != -1) {
                    expanded += size;
                    if (expanded > MAX_EXPANDED) throw new IOException("资料包展开超限");
                }
                if (result.putIfAbsent(name, data) != null) throw new IOException("资料包条目重复");
            }
        }
        return result;
    }

    static String text(String extension, byte[] bytes) throws IOException, XMLStreamException
    {
        return switch (extension) {
            case "doc" -> wordBinary(bytes);
            case "xls" -> excelBinary(bytes);
            case "docx" -> wordXml(parts(bytes, true).get(DOCUMENT));
            case "xlsx" -> excelXml(parts(bytes, true));
            default -> "";
        };
    }

    private static String wordBinary(byte[] bytes) throws IOException
    {
        try (var fs = new POIFSFileSystem(new ByteArrayInputStream(bytes));
            var input = fs.getRoot().createDocumentInputStream("WordDocument")) {
            var header = ByteBuffer.wrap(input.readNBytes(32)).order(ByteOrder.LITTLE_ENDIAN);
            // 仅处理连续存放、未加密的 Unicode 正文。复杂分片需专用解析器。
            if ((header.getShort(10) & 0x1104) != 0x1000) return "";
            int start = header.getInt(24);
            int end = header.getInt(28);
            if (start < 32 || end <= start || end > bytes.length) return "";
            input.skipNBytes(start - 32L);
            return new String(input.readNBytes(Math.min(PREVIEW_LIMIT * 2, end - start)), StandardCharsets.UTF_16LE);
        }
    }

    private static String excelBinary(byte[] bytes) throws IOException
    {
        var result = new StringBuilder();
        var format = new DataFormatter();
        try (var workbook = new HSSFWorkbook(new ByteArrayInputStream(bytes))) {
            for (var row : workbook.getSheetAt(0)) {
                for (var cell : row) {
                    result.append(format.formatCellValue(cell)).append('\t');
                    if (result.length() >= PREVIEW_LIMIT) return result.toString();
                }
                result.append('\n');
            }
        }
        return result.toString();
    }

    private static XMLStreamReader xml(byte[] data) throws XMLStreamException
    {
        var factory = XMLInputFactory.newDefaultFactory();
        factory.setProperty(XMLInputFactory.SUPPORT_DTD, false);
        factory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES, false);
        return factory.createXMLStreamReader(new ByteArrayInputStream(data));
    }

    private static String wordXml(byte[] data) throws XMLStreamException
    {
        var result = new StringBuilder();
        var reader = xml(data);
        try {
            while (reader.hasNext() && result.length() < PREVIEW_LIMIT) {
                reader.next();
                if (reader.isStartElement() && reader.getLocalName().equals("t")) result.append(reader.getElementText());
                if (reader.isEndElement() && reader.getLocalName().equals("p")) result.append('\n');
            }
        } finally {
            reader.close();
        }
        return result.toString();
    }

    private static List<String> sharedStrings(byte[] data) throws XMLStreamException
    {
        var strings = new ArrayList<String>();
        if (data == null) return strings;
        var reader = xml(data);
        var item = new StringBuilder();
        try {
            while (reader.hasNext()) {
                reader.next();
                if (reader.isStartElement() && reader.getLocalName().equals("t")) item.append(reader.getElementText());
                if (reader.isEndElement() && reader.getLocalName().equals("si")) {
                    strings.add(item.toString());
                    item.setLength(0);
                }
            }
        } finally {
            reader.close();
        }
        return strings;
    }

    private static String excelXml(Map<String, byte[]> parts) throws XMLStreamException
    {
        if (!parts.containsKey(SHEET)) return "";
        var strings = sharedStrings(parts.get(STRINGS));
        var reader = xml(parts.get(SHEET));
        var result = new StringBuilder();
        boolean shared = false;
        try {
            while (reader.hasNext() && result.length() < PREVIEW_LIMIT) {
                reader.next();
                if (reader.isEndElement() && reader.getLocalName().equals("row")) result.append('\n');
                if (!reader.isStartElement()) continue;
                switch (reader.getLocalName()) {
                    case "c" -> shared = "s".equals(reader.getAttributeValue(null, "t"));
                    case "t" -> result.append(reader.getElementText()).append('\t');
                    case "v" -> {
                        String value = reader.getElementText();
                        result.append(shared ? strings.get(Integer.parseInt(value)) : value).append('\t');
                    }
                }
            }
        } finally {
            reader.close();
        }
        return result.toString();
    }
}
