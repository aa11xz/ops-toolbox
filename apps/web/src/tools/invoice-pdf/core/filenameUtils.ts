import { safeFilename } from '../../../platform/excel/excelIo';

export function allocateUniqueExcelFilename(
  sellerName: string,
  pdfFilename: string,
  usedNamesLower: Set<string>,
): string {
  const stem = pdfFilename.replace(/\.[^.]+$/, '');
  const baseName = safeFilename(sellerName || stem, '未命名销售方');
  let candidate = baseName;
  let index = 2;
  while (usedNamesLower.has(candidate.toLowerCase())) {
    candidate = `${baseName}_${index++}`;
  }
  usedNamesLower.add(candidate.toLowerCase());
  return `${candidate}.xlsx`;
}
