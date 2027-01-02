import { SheetPressError, TIERS } from './errors.js';
import { stringifyDelimited } from './csv.js';
import { writeXlsxBytes } from './ooxml.js';

const STRICT_SIGNED_NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const LEADING_ZERO_CODE_RE = /^-?0\d+$/;
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const VALID_TARGETS = new Set(['xlsx', 'csv', 'tsv', 'sheets_values', 'email_drafts']);

function uint8ToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Exempts strict signed numeric literals (-1000, -49.90, 0, 0.50) within IEEE-754 15-digit
 * precision while keeping leading-zero codes (06236, 01012345678) and >15-digit IDs as text.
 */
export function escapeSpreadsheetCell(value) {
  if (value === null || value === undefined || value === '') {
    return { text: '', numeric: false };
  }
  const str = String(value);
  if (STRICT_SIGNED_NUMERIC_RE.test(str) && !LEADING_ZERO_CODE_RE.test(str)) {
    const digitCount = str.replace(/[^0-9]/g, '').length;
    if (digitCount <= 15) {
      return { text: str, numeric: true };
    }
    return { text: str, numeric: false };
  }
  if (FORMULA_TRIGGER_RE.test(str)) {
    return { text: `'${str}`, numeric: false };
  }
  return { text: str, numeric: false };
}

function interpolateTemplate(tpl, row) {
  return String(tpl || '').replace(/\{\{([^}]+)\}\}/g, (_, rawKey) => {
    const k = String(rawKey).trim();
    return Object.prototype.hasOwnProperty.call(row, k) && row[k] !== null && row[k] !== undefined
      ? String(row[k])
      : '';
  });
}

function sanitizeAttachmentName(raw) {
  const cleaned = String(raw || 'document')
    .replace(/[\x00-\x1F\x7F/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = (cleaned || 'document').replace(/\.pdf$/i, '').slice(0, 110).trim();
  return `${base || 'document'}.pdf`;
}

export function exportBundle(input = {}) {
  const rows = input.rows;
  const maxRows = input.max_rows ?? TIERS.free.rowLimit;
  const targets = Array.isArray(input.targets) && input.targets.length > 0 ? input.targets : ['csv'];

  if (!Array.isArray(rows)) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'rows must be an array of objects.' });
  }
  if (rows.length > maxRows) {
    throw new SheetPressError('E_ROW_LIMIT', {
      error: `Row count ${rows.length} exceeds limit ${maxRows}.`,
    });
  }
  for (const t of targets) {
    if (!VALID_TARGETS.has(t)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Unknown export target: ${t}` });
    }
  }

  // Strip operational `__sp_*` metadata while intentionally preserving `__calc_*` audit columns
  // (including `__calc_rounding_residual_micro`) so exported XLSX/CSV/TSV files keep the exact audit record.
  let headers = [];
  if (Array.isArray(input.headers) && input.headers.length > 0) {
    headers = input.headers.filter((h) => !String(h).startsWith('__sp_'));
  } else {
    const seen = new Set();
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      for (const k of Object.keys(r)) {
        if (!k.startsWith('__sp_')) seen.add(k);
      }
    }
    headers = Array.from(seen);
  }

  const needsSafeRows = targets.includes('csv') || targets.includes('tsv') || targets.includes('sheets_values');
  const safeHeaders = needsSafeRows ? headers.map((h) => escapeSpreadsheetCell(h).text) : headers;
  const safeRows = needsSafeRows
    ? rows.map((row) => {
        const out = {};
        for (let idx = 0; idx < headers.length; idx++) {
          const cell = escapeSpreadsheetCell(row?.[headers[idx]]);
          out[safeHeaders[idx]] = cell.text;
        }
        return out;
      })
    : null;

  const csvBom = input.csv_bom !== false;
  const result = {
    ok: true,
    row_count: rows.length,
    headers,
  };

  if (targets.includes('xlsx')) {
    const xlsxBytes = writeXlsxBytes({
      sheetName: input.sheet_name || input.pack_id || 'Sheet1',
      headers,
      rows,
      escapeCell: escapeSpreadsheetCell,
    });
    result.xlsx_base64 = uint8ToBase64(xlsxBytes);
  }

  if (targets.includes('csv')) {
    result.csv = stringifyDelimited(safeHeaders, safeRows, ',', csvBom);
  }

  if (targets.includes('tsv')) {
    result.tsv = stringifyDelimited(safeHeaders, safeRows, '\t', csvBom);
  }

  if (targets.includes('sheets_values')) {
    const matrix = [safeHeaders.slice()];
    for (const sr of safeRows) {
      matrix.push(safeHeaders.map((h) => sr[h] ?? ''));
    }
    result.sheets_values = matrix;
  }

  if (targets.includes('email_drafts')) {
    const eo = input.email_options || {};
    const toField = eo.to_field || headers.find((h) => /email|이메일|메일/i.test(h)) || 'Email';
    const subjTpl = eo.subject_template || 'Your document from SheetPress';
    const bodyTpl = eo.body_template || 'Please find your document attached.';
    const attTpl = eo.attachment_pattern || '{{doc_number}}-document.pdf';
    result.email_drafts = rows.map((r, idx) => ({
      to: String(r?.[toField] ?? '').trim(),
      subject: interpolateTemplate(subjTpl, r),
      body_md: interpolateTemplate(bodyTpl, r),
      attachment_name: sanitizeAttachmentName(interpolateTemplate(attTpl, r) || `document-${idx + 1}.pdf`),
    }));
  }

  return result;
}
