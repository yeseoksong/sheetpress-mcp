import { Unzip, UnzipInflate, zipSync, strToU8, strFromU8 } from 'fflate';
import { SheetPressError } from './errors.js';

const DEFAULT_MAX_COMPRESSED = 5 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 64;
const DEFAULT_MAX_ENTRY_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_XLSX_COLS = 16384; // Excel XFD hard ceiling
const MAX_XLSX_ROWS = 10000;
const MAX_XLSX_CELLS = 50000;

const NAMED_XML_ENTITIES = Object.freeze({
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
});

function decodeXmlEntities(text) {
  return String(text || '').replace(
    /&(?:#x([0-9A-Fa-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/g,
    (_m, hex, dec, named) => {
      if (named) return NAMED_XML_ENTITIES[named];
      const cp = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return '';
      }
      return String.fromCodePoint(cp);
    }
  );
}

export function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertSafeXml(xmlText, entryName) {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new SheetPressError('E_XLSX_UNSAFE_XML', {
      error: `Forbidden DTD/ENTITY declaration in ${entryName}.`,
    });
  }
}

function concatChunks(chunks, totalLen) {
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function unzipBounded(bytes, opts = {}) {
  const maxCompressed = opts.maxCompressedBytes ?? DEFAULT_MAX_COMPRESSED;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = opts.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'XLSX data must be a non-empty Uint8Array.' });
  }
  if (bytes.byteLength > maxCompressed) {
    throw new SheetPressError('E_XLSX_BOUNDS', {
      error: `Compressed XLSX (${bytes.byteLength} bytes) exceeds ${maxCompressed} byte cap.`,
    });
  }

  const files = new Map();
  let entryCount = 0;
  let totalBytes = 0;
  let fatalError = null;

  const uz = new Unzip((file) => {
    if (fatalError) return;
    entryCount++;
    if (entryCount > maxEntries) {
      fatalError = new SheetPressError('E_XLSX_BOUNDS', {
        error: `XLSX entry count exceeds ${maxEntries}.`,
      });
      return;
    }

    const name = file.name.replace(/^\/+/, '');
    if (name.includes('..')) {
      fatalError = new SheetPressError('E_XLSX_BOUNDS', {
        error: `Invalid archive entry path: ${name}`,
      });
      return;
    }

    const chunks = [];
    let entryBytes = 0;
    let entryDone = false;

    file.ondata = (err, data, final) => {
      if (fatalError || entryDone) return;
      if (err) {
        fatalError = new SheetPressError('E_XLSX_BOUNDS', { error: `ZIP inflate error: ${err.message}` });
        return;
      }
      if (data && data.byteLength > 0) {
        entryBytes += data.byteLength;
        totalBytes += data.byteLength;
        if (entryBytes > maxEntryBytes || totalBytes > maxTotalBytes) {
          entryDone = true;
          fatalError = new SheetPressError('E_XLSX_BOUNDS', {
            error: `XLSX decompressed output exceeded safe memory budget (entry=${entryBytes}, total=${totalBytes}).`,
          });
          file.terminate();
          return;
        }
        chunks.push(data.slice());
      }
      if (final) {
        entryDone = true;
        files.set(name, concatChunks(chunks, entryBytes));
      }
    };

    try {
      file.start();
    } catch (err) {
      if (!fatalError) {
        fatalError = new SheetPressError('E_XLSX_BOUNDS', { error: `ZIP entry read error: ${err.message}` });
      }
    }
  });
  uz.register(UnzipInflate);

  try {
    // Feed in 1 KB slices so live streaming bounds abort zip bombs with minimal overshoot.
    const SLICE = 1024;
    for (let off = 0; off < bytes.byteLength; off += SLICE) {
      if (fatalError) break;
      const end = Math.min(off + SLICE, bytes.byteLength);
      uz.push(bytes.subarray(off, end), end === bytes.byteLength);
    }
  } catch (err) {
    if (!fatalError) {
      fatalError = new SheetPressError('E_XLSX_BOUNDS', {
        error: `Invalid XLSX archive: ${err.message}`,
        details: { reason: 'ZIP_CORRUPT' },
      });
    }
  }

  if (fatalError) throw fatalError;
  return files;
}

function colRefToIndex(ref) {
  const letters = String(ref || '').match(/^[A-Za-z]+/);
  if (!letters) return -1;
  if (letters[0].length > 3) {
    throw new SheetPressError('E_XLSX_BOUNDS', { error: `Column reference exceeds Excel XFD limit: ${ref}` });
  }
  let col = 0;
  for (const ch of letters[0].toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  const idx = col - 1;
  if (idx >= MAX_XLSX_COLS) {
    throw new SheetPressError('E_XLSX_BOUNDS', { error: `Column reference exceeds Excel XFD limit (${MAX_XLSX_COLS}): ${ref}` });
  }
  return idx;
}

function indexToColRef(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseSharedStrings(xml) {
  assertSafeXml(xml, 'xl/sharedStrings.xml');
  const out = [];
  const siMatches = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
  for (const m of siMatches) {
    const inner = m[1];
    const parts = [];
    for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      parts.push(decodeXmlEntities(tm[1]));
    }
    out.push(parts.join(''));
  }
  return out;
}

function parseWorksheetTarget(workbookXml, relsXml, requestedSheetName) {
  if (requestedSheetName !== undefined && requestedSheetName !== null && typeof requestedSheetName !== 'string') {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'sheet_name must be a string.' });
  }
  assertSafeXml(workbookXml, 'xl/workbook.xml');
  const sheets = [];
  for (const m of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = m[1];
    const name = decodeXmlEntities(attrs.match(/\bname="([^"]*)"/)?.[1] || '');
    const rid = attrs.match(/\br:id="([^"]*)"/)?.[1] || '';
    if (rid) sheets.push({ name, rid });
  }
  const sheetNames = sheets.length > 0
    ? sheets.map((s, idx) => s.name || `Sheet${idx + 1}`)
    : ['Sheet1'];
  const boundedAvailable = sheetNames.slice(0, 32).map((n) => String(n).slice(0, 80));

  if (sheets.length === 0) {
    if (requestedSheetName && requestedSheetName.trim() && requestedSheetName.trim().toLowerCase() !== 'sheet1') {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `Worksheet not found: ${requestedSheetName}`,
        details: { available_sheets: boundedAvailable },
      });
    }
    return { sheetName: 'Sheet1', sheetNames: boundedAvailable, path: 'xl/worksheets/sheet1.xml' };
  }

  let chosen = sheets[0];
  if (requestedSheetName && requestedSheetName.trim()) {
    const exact = sheets.find((s) => s.name === requestedSheetName) ||
      sheets.find((s) => s.name === requestedSheetName.trim());
    if (exact) {
      chosen = exact;
    } else {
      const reqLower = requestedSheetName.normalize('NFC').trim().toLowerCase();
      const ciMatches = sheets.filter(
        (s) => String(s.name || '').normalize('NFC').trim().toLowerCase() === reqLower
      );
      if (ciMatches.length === 1) {
        chosen = ciMatches[0];
      } else if (ciMatches.length > 1) {
        throw new SheetPressError('E_INVALID_INPUT', {
          error: `Ambiguous worksheet name "${requestedSheetName}"; specify exact case.`,
          details: { available_sheets: boundedAvailable },
        });
      } else {
        const preview = boundedAvailable.slice(0, 8).join(', ');
        throw new SheetPressError('E_INVALID_INPUT', {
          error: `Worksheet not found: ${requestedSheetName} (available: ${preview})`,
          details: { available_sheets: boundedAvailable },
        });
      }
    }
  }

  let target = '';
  if (relsXml) {
    assertSafeXml(relsXml, 'xl/_rels/workbook.xml.rels');
    for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
      const attrs = m[1];
      const id = attrs.match(/\bId="([^"]*)"/)?.[1];
      const tgt = attrs.match(/\bTarget="([^"]*)"/)?.[1];
      if (id === chosen.rid && tgt) {
        target = tgt.replace(/^\/+/, '');
        break;
      }
    }
    if (!target) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `Unresolved worksheet relationship id: ${chosen.rid}`,
        details: { reason: 'UNRESOLVED_SHEET_RID' },
      });
    }
  } else {
    target = 'worksheets/sheet1.xml';
  }
  const normalized = target.startsWith('xl/') ? target : `xl/${target}`;
  return { sheetName: chosen.name || 'Sheet1', sheetNames: boundedAvailable, path: normalized };
}

function extractInlineText(cellXml) {
  const parts = [];
  for (const tm of cellXml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
    parts.push(decodeXmlEntities(tm[1]));
  }
  return parts.join('');
}

export function readXlsxFirstSheet(bytes, options = {}) {
  if (options.sheetName !== undefined && options.sheetName !== null && typeof options.sheetName !== 'string') {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'sheet_name must be a string.' });
  }
  const files = unzipBounded(bytes, options);
  const workbookBytes = files.get('xl/workbook.xml');
  const relsBytes = files.get('xl/_rels/workbook.xml.rels');
  let sheetName = 'Sheet1';
  let sheetNames = ['Sheet1'];
  let sheetPath = 'xl/worksheets/sheet1.xml';
  if (workbookBytes) {
    const resolvedTarget = parseWorksheetTarget(
      strFromU8(workbookBytes),
      relsBytes ? strFromU8(relsBytes) : '',
      options.sheetName
    );
    sheetName = resolvedTarget.sheetName;
    sheetNames = resolvedTarget.sheetNames;
    sheetPath = resolvedTarget.path;
  } else if (options.sheetName && options.sheetName.trim() && options.sheetName.trim().toLowerCase() !== 'sheet1') {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Worksheet not found: ${options.sheetName}`,
      details: { available_sheets: sheetNames },
    });
  }

  const sheetBytes = files.get(sheetPath);
  if (!sheetBytes) {
    throw new SheetPressError('E_INVALID_INPUT', { error: `Missing worksheet XML: ${sheetPath}` });
  }
  const sheetXml = strFromU8(sheetBytes);
  assertSafeXml(sheetXml, sheetPath);

  const sharedBytes = files.get('xl/sharedStrings.xml');
  const sharedStrings = sharedBytes ? parseSharedStrings(strFromU8(sharedBytes)) : [];

  const matrix = [];
  let maxCols = 0;
  let totalCells = 0;

  for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (matrix.length >= MAX_XLSX_ROWS) {
      throw new SheetPressError('E_XLSX_BOUNDS', { error: `Worksheet row count exceeds ${MAX_XLSX_ROWS} parse budget.` });
    }
    const rowBody = rm[1];
    const rowArr = [];
    let autoCol = 0;
    for (const cm of rowBody.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = attrs.match(/\br="([^"]*)"/)?.[1] || '';
      const colIdx = ref ? colRefToIndex(ref) : autoCol;
      if (colIdx < 0) continue;
      if (colIdx >= MAX_XLSX_COLS) {
        throw new SheetPressError('E_XLSX_BOUNDS', { error: `Column index exceeds Excel XFD limit (${MAX_XLSX_COLS}).` });
      }
      totalCells++;
      if (totalCells > MAX_XLSX_CELLS) {
        throw new SheetPressError('E_XLSX_BOUNDS', { error: `Worksheet cell count exceeds ${MAX_XLSX_CELLS} parse budget.` });
      }
      autoCol = colIdx + 1;
      const cellType = attrs.match(/\bt="([^"]*)"/)?.[1] || '';

      let val = '';
      if (cellType === 'inlineStr') {
        val = extractInlineText(inner);
      } else if (cellType === 's') {
        const idxStr = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] || '';
        const idx = Number.parseInt(idxStr, 10);
        val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
      } else if (cellType === 'b') {
        const v = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] || '0';
        val = v === '1' ? 'TRUE' : 'FALSE';
      } else {
        const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        val = vMatch ? decodeXmlEntities(vMatch[1]) : '';
      }
      rowArr[colIdx] = val;
      if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
    }
    if (rowArr.length > 0) matrix.push(rowArr);
  }

  if (matrix.length === 0) {
    return { sheetName, active_sheet: sheetName, sheet_names: sheetNames, headers: [], rows: [] };
  }
  if (matrix.length * maxCols > MAX_XLSX_CELLS * 4) {
    throw new SheetPressError('E_XLSX_BOUNDS', {
      error: `Worksheet materialized grid (${matrix.length}x${maxCols}) exceeds safe memory budget.`,
    });
  }

  const rawHeaders = [];
  const headerCounts = new Map();
  for (let c = 0; c < maxCols; c++) {
    const clean = String(matrix[0][c] ?? '').trim() || `col_${c + 1}`;
    const prevCount = headerCounts.get(clean) || 0;
    if (prevCount === 0) {
      headerCounts.set(clean, 1);
      rawHeaders.push(clean);
    } else {
      let suffix = prevCount + 1;
      while (headerCounts.has(`${clean}_${suffix}`)) suffix++;
      headerCounts.set(clean, suffix);
      headerCounts.set(`${clean}_${suffix}`, 1);
      rawHeaders.push(`${clean}_${suffix}`);
    }
  }
  const keepIndices = rawHeaders
    .map((h, i) => (h.startsWith('__sp_') ? -1 : i))
    .filter((i) => i >= 0);
  const headers = keepIndices.map((i) => rawHeaders[i]);

  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const src = matrix[r];
    if (!src || src.every((v) => String(v ?? '').trim() === '')) continue;
    const obj = {};
    for (const i of keepIndices) {
      obj[rawHeaders[i]] = src[i] !== undefined ? String(src[i]) : '';
    }
    rows.push(obj);
  }

  return { sheetName, active_sheet: sheetName, sheet_names: sheetNames, headers, rows };
}

function sanitizeSheetName(raw) {
  const cleaned = String(raw || 'Sheet1').replace(/[:\\/?*\[\]]/g, ' ').trim();
  return (cleaned || 'Sheet1').slice(0, 31);
}

export function writeXlsxBytes({ sheetName = 'Sheet1', headers = [], rows = [], escapeCell }) {
  const safeSheet = sanitizeSheetName(sheetName);
  const colWidths = headers.map((h) => {
    let maxLen = String(h).length;
    for (const r of rows) {
      const len = String(r[h] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    return Math.min(48, Math.max(12, maxLen + 4));
  });

  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const headerCells = headers
    .map((h, i) => {
      const ref = `${indexToColRef(i)}1`;
      return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXml(h)}</t></is></c>`;
    })
    .join('');

  const bodyRowsXml = rows
    .map((row, rIdx) => {
      const rowNum = rIdx + 2;
      const cells = headers
        .map((h, cIdx) => {
          const ref = `${indexToColRef(cIdx)}${rowNum}`;
          const rawVal = row[h];
          if (rawVal === null || rawVal === undefined || rawVal === '') {
            return `<c r="${ref}" t="inlineStr"><is><t></t></is></c>`;
          }
          const cell = escapeCell
            ? escapeCell(rawVal)
            : { text: String(rawVal), numeric: false };
          if (cell.numeric) {
            return `<c r="${ref}" t="n"><v>${escapeXml(cell.text)}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.text)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cells}</row>`;
    })
    .join('');

  const sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    (colsXml ? `<cols>${colsXml}</cols>` : '') +
    '<sheetData>' +
    `<row r="1">${headerCells}</row>` +
    bodyRowsXml +
    '</sheetData></worksheet>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
      '<font><sz val="11"/><name val="Arial"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF14201B"/><name val="Arial"/></font>' +
    '</fonts>' +
    '<fills count="2">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F2EC"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
      '<border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left/><right/><top style="thin"><color rgb="FF14201B"/></top><bottom style="medium"><color rgb="FF14201B"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="1" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '</cellXfs></styleSheet>';

  const entries = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>'
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>'
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${escapeXml(safeSheet)}" sheetId="1" r:id="rId1"/></sheets>` +
      '</workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>'
    ),
    'xl/styles.xml': strToU8(stylesXml),
    'xl/worksheets/sheet1.xml': strToU8(sheetXml),
  };

  return zipSync(entries, { level: 6 });
}
