/** Validate the Excel container before replacing a user-selected file. */
export function isExcelWorkbook(bytes: Buffer) {
  return bytes.length >= 22 && bytes.readUInt32LE(0) === 0x04034b50 &&
    bytes.includes('[Content_Types].xml') && bytes.includes('xl/workbook.xml') &&
    bytes.includes('PK\x05\x06', -65557)
}
