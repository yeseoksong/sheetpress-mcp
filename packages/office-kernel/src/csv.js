/**
 * Pure-JS RFC-4180 CSV/TSV parser & serializer (BOM-safe, multiline quoted cells)
 * plus GitHub-flavored Markdown pipe table parser. Zero node:* imports.
 */
export function stripBom(text) {
  const s = String(text ?? '');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function parseDelimitedRows(rawText, delimiter = ',') {
  const text = stripBom(rawText);
  if (!text.trim()) return [];
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (text[i + 1] === '\n') i++;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop trailing completely blank lines
  while (rows.length > 0 && rows[rows.length - 1].every((c) => String(c).trim() === '')) {
    rows.pop();
  }
  return rows;
}

function matrixToObjects(matrix) {
  if (!matrix || matrix.length === 0) {
    return { headers: [], rows: [] };
  }
  const rawHeaders = matrix[0].map((h, idx) => {
    const clean = String(h ?? '').trim();
    return clean || `col_${idx + 1}`;
  });
  const headers = rawHeaders.filter((h) => !h.startsWith('__sp_'));
  const keepIndices = rawHeaders.map((h, idx) => (h.startsWith('__sp_') ? -1 : idx)).filter((i) => i >= 0);

  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const src = matrix[r];
    if (src.every((v) => String(v ?? '').trim() === '')) continue;
    const obj = {};
    for (let k = 0; k < keepIndices.length; k++) {
      const idx = keepIndices[k];
      obj[rawHeaders[idx]] = src[idx] !== undefined ? String(src[idx]) : '';
    }
    rows.push(obj);
  }
  return { headers, rows };
}

export function parseDelimited(rawText, delimiter = ',') {
  return matrixToObjects(parseDelimitedRows(rawText, delimiter));
}

function splitMarkdownLine(line) {
  let clean = line.trim();
  if (clean.startsWith('|')) clean = clean.slice(1);
  if (clean.endsWith('|')) clean = clean.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '\\' && clean[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseMarkdownTable(rawText) {
  const lines = stripBom(rawText)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes('|'));
  if (lines.length < 2) return { headers: [], rows: [] };

  let start = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    const sep = splitMarkdownLine(lines[i + 1]);
    if (sep.length > 0 && sep.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, '')))) {
      start = i;
      break;
    }
  }
  const headerCells = splitMarkdownLine(lines[start]);
  const matrix = [headerCells];
  for (let r = start + 2; r < lines.length; r++) {
    if (!lines[r].includes('|')) break;
    matrix.push(splitMarkdownLine(lines[r]));
  }
  return matrixToObjects(matrix);
}

export function formatDelimitedCell(value, delimiter = ',') {
  const str = String(value ?? '');
  const needsQuote = str.includes('"') || str.includes('\n') || str.includes('\r') || str.includes(delimiter);
  if (!needsQuote) return str;
  return `"${str.replace(/"/g, '""')}"`;
}

export function stringifyDelimited(headers, rows, delimiter = ',', includeBom = false) {
  const lines = [headers.map((h) => formatDelimitedCell(h, delimiter)).join(delimiter)];
  for (const row of rows) {
    lines.push(headers.map((h) => formatDelimitedCell(row[h] ?? '', delimiter)).join(delimiter));
  }
  const body = lines.join('\r\n');
  return includeBom ? `\uFEFF${body}` : body;
}
