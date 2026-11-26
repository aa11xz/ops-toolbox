import JSZip from 'jszip';
import { writeStyledWorkbook, type CellValue } from '../../../platform/excel/excelIo';
import { FIELD_ORDER, SUMMARY_FIELDS } from './fieldDefinitions';
import { allocateUniqueExcelFilename } from './filenameUtils';

export interface ParsedInvoiceRecord {
  pdfName: string;
  fields: Record<string, string>;
}

export async function exportMergedInvoiceExcel(
  records: ParsedInvoiceRecord[],
): Promise<ArrayBuffer> {
  const summaryRows: CellValue[][] = records.map((r) =>
    SUMMARY_FIELDS.map((f) => r.fields[f] ?? ''),
  );
  const mappingRows: CellValue[][] = records.map((r, i) => [
    r.pdfName,
    r.fields['发票号码'] ?? '',
    r.fields['销售方名称'] ?? '',
    i + 1,
  ]);
  const fullDetailHeaders = ['来源PDF', ...FIELD_ORDER];
  const fullDetailRows: CellValue[][] = records.map((r) => [
    r.pdfName,
    ...FIELD_ORDER.map((f) => r.fields[f] ?? ''),
  ]);

  return writeStyledWorkbook([
    {
      name: '汇总结果',
      headers: SUMMARY_FIELDS,
      rows: summaryRows,
    },
    {
      name: '全字段明细总表',
      headers: fullDetailHeaders,
      rows: fullDetailRows,
    },
    {
      name: '文件对应关系',
      headers: ['pdf_name', '发票号码', '销售方名称', '序号'],
      rows: mappingRows,
    },
  ]);
}

export async function exportInvoiceZipPackage(
  records: ParsedInvoiceRecord[],
): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const usedNames = new Set<string>();
  const mappings: CellValue[][] = [];

  for (const r of records) {
    const seller = r.fields['销售方名称'] ?? '';
    const excelName = allocateUniqueExcelFilename(seller, r.pdfName, usedNames);
    const kvRows: CellValue[][] = Object.entries(r.fields).map(([k, v]) => [k, v]);
    const detailBuf = await writeStyledWorkbook([
      {
        name: '结构化结果',
        headers: ['字段', '值'],
        rows: kvRows,
      },
    ]);
    zip.file(excelName, detailBuf);
    mappings.push([r.pdfName, excelName]);
  }

  const summaryBuf = await writeStyledWorkbook([
    {
      name: '汇总结果',
      headers: SUMMARY_FIELDS,
      rows: records.map((r) => SUMMARY_FIELDS.map((f) => r.fields[f] ?? '')),
    },
  ]);
  zip.file('汇总结果.xlsx', summaryBuf);

  const mappingBuf = await writeStyledWorkbook([
    {
      name: '文件对应关系',
      headers: ['pdf_name', 'excel_name'],
      rows: mappings,
    },
  ]);
  zip.file('文件对应关系.xlsx', mappingBuf);

  const u8 = await zip.generateAsync({ type: 'uint8array' });
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}
