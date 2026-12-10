import type { Workbook } from 'exceljs';

export async function createExcelWorkbook(): Promise<Workbook> {
  const excelMod: any = await import('exceljs');
  const WorkbookCtor = excelMod.Workbook || excelMod.default?.Workbook;
  return new WorkbookCtor();
}

export type ExcelColumnFormat = 'text' | 'center' | 'integer' | 'decimal' | 'currency';

export interface StyledExcelColumn {
  header: string;
  format?: ExcelColumnFormat;
  minWidth?: number;
  maxWidth?: number;
  wrapText?: boolean;
  sumInFooter?: boolean;
}

export interface StyledExcelSheetConfig {
  sheetName: string;
  companyHeader: string;
  reportTitle: string;
  subtitle?: string;
  columns: StyledExcelColumn[];
  rows: (string | number | null | undefined)[][];
  footerLabel?: string;
  accentColorArgb?: string;
}

function getColumnLetter(colNumber: number): string {
  let n = colNumber;
  let letter = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter || 'A';
}

export function addStyledExcelSheet(workbook: Workbook, config: StyledExcelSheetConfig): void {
  const colCount = Math.max(1, config.columns.length);
  const lastCol = getColumnLetter(colCount);
  const accent = config.accentColorArgb || 'FF1E3A8A';

  const ws = workbook.addWorksheet(config.sheetName.slice(0, 31), {
    views: [{ showGridLines: true, state: 'frozen', ySplit: 5 }],
  });

  // 1. Encabezado Corporativo Ejecutivo (Filas 1 - 3)
  ws.mergeCells(`A1:${lastCol}1`);
  const c1 = ws.getCell('A1');
  c1.value = config.companyHeader.toUpperCase();
  c1.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 25;

  ws.mergeCells(`A2:${lastCol}2`);
  const c2 = ws.getCell('A2');
  c2.value = config.reportTitle;
  c2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: accent } };
  c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  ws.mergeCells(`A3:${lastCol}3`);
  const c3 = ws.getCell('A3');
  c3.value = config.subtitle || `Emitido: ${new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' })}`;
  c3.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF475569' } };
  c3.border = { bottom: { style: 'medium', color: { argb: accent } } };
  c3.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(3).height = 18;

  ws.getRow(4).height = 8;

  // 2. Cabecera de Tabla (Fila 5)
  const headerRow = ws.getRow(5);
  headerRow.values = config.columns.map((c) => c.header);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: accent } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: accent } },
      bottom: { style: 'thin', color: { argb: accent } },
      left: { style: 'thin', color: { argb: 'FF3B82F6' } },
      right: { style: 'thin', color: { argb: 'FF3B82F6' } },
    };
  });

  // AutoFilter en fila de encabezados
  ws.autoFilter = `A5:${lastCol}5`;

  // 3. Filas de Datos con formato tipado y Zebra Striping
  const sums = new Array<number>(colCount).fill(0);
  const maxLens = config.columns.map((c) => c.header.length);

  config.rows.forEach((rowVals, rIdx) => {
    const row = ws.addRow(rowVals.map((v) => (v === undefined || v === null ? '' : v)));
    row.height = 21;
    const isEven = rIdx % 2 === 1;
    const rowBg = isEven ? 'FFF8FAFC' : 'FFFFFFFF';

    for (let cIdx = 0; cIdx < colCount; cIdx++) {
      const colCfg = config.columns[cIdx];
      const fmt = colCfg.format || 'text';
      const cell = row.getCell(cIdx + 1);
      const rawVal = rowVals[cIdx];

      if ((fmt === 'currency' || fmt === 'decimal' || fmt === 'integer') && typeof rawVal === 'number' && !isNaN(rawVal)) {
        sums[cIdx] += rawVal;
      }

      const displayLen = fmt === 'currency' && typeof rawVal === 'number'
        ? `S/ ${rawVal.toFixed(2)}`.length + 2
        : String(rawVal ?? '').length;
      if (displayLen > maxLens[cIdx]) {
        maxLens[cIdx] = displayLen;
      }

      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };

      if (fmt === 'currency') {
        cell.numFmt = '"S/ "#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (fmt === 'decimal') {
        cell.numFmt = '#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (fmt === 'integer') {
        cell.numFmt = '#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (fmt === 'center') {
        cell.numFmt = '@';
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: Boolean(colCfg.wrapText) };
      } else {
        cell.numFmt = '@';
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: Boolean(colCfg.wrapText) };
      }
    }
  });

  // 4. Fila de Totales si al menos una columna tiene sumInFooter
  const hasFooter = config.columns.some((c) => c.sumInFooter);
  if (hasFooter && config.rows.length > 0) {
    const footerValues = config.columns.map((c, idx) => {
      if (idx === 0) return config.footerLabel || `TOTALES (${config.rows.length} reg.)`;
      if (c.sumInFooter) return Math.round(sums[idx] * 100) / 100;
      return '';
    });
    const fRow = ws.addRow(footerValues);
    fRow.height = 24;
    for (let cIdx = 0; cIdx < colCount; cIdx++) {
      const colCfg = config.columns[cIdx];
      const cell = fRow.getCell(cIdx + 1);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
      cell.border = {
        top: { style: 'thin', color: { argb: accent } },
        bottom: { style: 'double', color: { argb: accent } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
      if (colCfg.sumInFooter) {
        if (colCfg.format === 'currency') {
          cell.numFmt = '"S/ "#,##0.00';
        } else if (colCfg.format === 'integer') {
          cell.numFmt = '#,##0';
        } else {
          cell.numFmt = '#,##0.00';
        }
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: cIdx === 0 ? 'left' : 'center' };
      }
    }
  }

  // 5. Ajuste automático del ancho de columnas para evitar textos cortados
  for (let cIdx = 0; cIdx < colCount; cIdx++) {
    const colCfg = config.columns[cIdx];
    const minW = colCfg.minWidth ?? 11;
    const maxW = colCfg.maxWidth ?? 44;
    const padded = maxLens[cIdx] + 4;
    ws.getColumn(cIdx + 1).width = Math.max(minW, Math.min(maxW, padded));
  }
}

export async function downloadExcelWorkbook(workbook: Workbook, filename: string): Promise<void> {
  const buf = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.URL.revokeObjectURL(url);
}
