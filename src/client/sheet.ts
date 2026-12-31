import { readCsv } from '../domain/csv.ts';
import { readSheetRows, type Sheet } from '../domain/import.ts';
import { t } from '../i18n/index.ts';

const largestFile = 5_000_000;
const failed = (fault: string): Sheet => ({ rows: [], unknown: [], fault });

/** Reads a spreadsheet in the browser. The file itself is never sent anywhere. */
export async function readSheetFile(file: File): Promise<Sheet> {
  if (file.size > largestFile) return failed(t('import.tooLarge'));
  try {
    const content = new Uint8Array(await file.arrayBuffer());
    // An .xlsx file is a zip archive, which always starts with "PK".
    const isExcel = content[0] === 0x50 && content[1] === 0x4b;
    return readSheetRows(isExcel ? await readExcel(file) : readCsv(decode(content)));
  } catch {
    return failed(t('import.unreadable'));
  }
}

async function readExcel(file: File): Promise<string[][]> {
  // Loaded only when someone chooses an Excel file.
  const { readSheet } = await import('read-excel-file/browser');
  const rows = await readSheet(file);
  return rows.map((row) => row.map(cellText));
}

function cellText(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  // Excel keeps 1299.3 as 1299.3000000000002.
  if (typeof cell === 'number') return String(Number(cell.toFixed(6)));
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  return String(cell);
}

/** Old versions of Excel save .csv files in a Windows alphabet or in UTF-16. */
function decode(content: Uint8Array): string {
  if (content[0] === 0xff && content[1] === 0xfe) return new TextDecoder('utf-16le').decode(content);
  // Other binary files, such as .xls and .pdf, hold zero bytes. Text never does.
  if (content.includes(0)) throw new Error('This is not text.');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    return new TextDecoder('windows-1252').decode(content);
  }
}
