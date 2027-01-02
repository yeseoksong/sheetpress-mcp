import { SheetPressError, TIERS } from './errors.js';
import { getPack, getAutoDetectPacks } from './packs/index.js';
import { parseDelimited, parseMarkdownTable, stripBom } from './csv.js';
import { readXlsxFirstSheet } from './ooxml.js';
import { sha256Hex } from './sha256.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STRICT_SIGNED_NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const AMBIGUOUS_LOCALE_NUM_RE = /^\d{1,3}([.,])\d{3}$/;
const CJK_RE = /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

// Exact keyword dictionary matching frozen packages/addon-sheetpress/PdfEngine.js:55-66
const AUTO_MAP_RULES = Object.freeze({
  recipient_name: ['name', 'recipient', 'client', 'customer', 'student', 'attendee', '이름', '성명', '수신자', '고객명', '학생명', '수강생', '참가자'],
  recipient_email: ['email', 'e-mail', 'mail', '이메일', '메일', '전자우편', '이메일 주소'],
  document_title: ['title', 'subject', 'course', 'event', 'item', 'description', '제목', '문서명', '과정명', '행사명', '품목', '항목'],
  amount: ['amount', 'total', 'price', 'fee', 'cost', 'subtotal', '금액', '합계', '단가', '비용', '결제액', '총액'],
  date: ['date', 'issued', 'due', 'created', 'timestamp', '날짜', '일자', '발행일', '작성일', '결제일'],
  organization: ['company', 'org', 'organization', 'issuer', 'school', '회사', '기관', '상호', '발행처', '학교', '학원'],
  doc_number: ['invoice', 'no', 'number', 'id', 'ref', 'ticket', 'code', '번호', '문서번호', '영수번호', '티켓번호', '코드'],
  score: ['score', 'grade', 'rank', 'result', '점수', '성적', '등급', '총점', '결과'],
  course: ['course', 'program', 'class', 'session', '과정', '프로그램', '강의', '반'],
  notes: ['note', 'notes', 'memo', 'comment', 'remarks', '비고', '메모', '안내', '코멘트'],
});

const TEMPLATE_CONFIDENCE = Object.freeze({
  certificate: 0.92,
  score_report: 0.9,
  event_ticket: 0.9,
  quote: 0.88,
  receipt: 0.88,
  invoice: 0.86,
  formal_letter: 0.8,
  row_summary: 0.55,
});

export function containsCjk(text) {
  return CJK_RE.test(String(text || ''));
}

export function isFormulaTrigger(rawValue) {
  const s = String(rawValue ?? '');
  if (!s) return false;
  if (!FORMULA_TRIGGER_RE.test(s)) return false;
  if (STRICT_SIGNED_NUMERIC_RE.test(s)) return false;
  return true;
}

function measureByteLength(data) {
  if (data instanceof Uint8Array) return data.byteLength;
  const text = typeof data === 'string' ? data : JSON.stringify(data ?? '');
  return new TextEncoder().encode(text).byteLength;
}

function autoDetectPackAndMapping(headers, sampleRow) {
  const normalizedHeaders = [];
  for (let i = 0; i < headers.length; i++) {
    const rawH = String(headers[i] || '').trim();
    if (!rawH || rawH.startsWith('__sp_')) continue;
    normalizedHeaders.push({ raw: rawH, lower: rawH.toLowerCase(), idx: i });
  }

  const mapping = {};
  const matchedHeaders = new Set();

  for (const field of Object.keys(AUTO_MAP_RULES)) {
    const keywords = AUTO_MAP_RULES[field];
    let best = '';
    let bestScore = 0;
    for (const nh of normalizedHeaders) {
      const sampleVal = sampleRow && sampleRow[nh.raw] !== undefined && sampleRow[nh.raw] !== null
        ? String(sampleRow[nh.raw]).trim()
        : '';
      const isEmailSample = EMAIL_RE.test(sampleVal);
      for (const kw of keywords) {
        let s = 0;
        const isShortAscii = /^[a-z0-9]{1,3}$/.test(kw);
        if (nh.lower === kw) s = 100;
        else if (isShortAscii) {
          const tokenRe = new RegExp(`(^|[^a-z0-9])${kw}([^a-z0-9]|$)`);
          if (tokenRe.test(nh.lower)) s = 70;
        } else if (nh.lower.includes(kw)) {
          s = 60 + Math.min(20, kw.length);
        }
        if (field === 'recipient_name' && s > 0) {
          if (/(^|[^a-z0-9])(id|no|number|code)([^a-z0-9]|$)|번호|코드/.test(nh.lower)) s -= 25;
          if (/(^|[^a-z0-9])name([^a-z0-9]|$)|성명|이름/.test(nh.lower)) s += 15;
        }
        if (field === 'recipient_email' && isEmailSample) s += 40;
        if (s > bestScore) {
          bestScore = s;
          best = nh.raw;
        }
      }
      if (field === 'recipient_email' && isEmailSample && bestScore < 40) {
        bestScore = 40;
        best = nh.raw;
      }
    }
    if (best) {
      mapping[field] = best;
      matchedHeaders.add(best);
    }
  }

  const joined = normalizedHeaders.map((x) => x.lower).join(' ');
  let templateId = 'row_summary';
  for (const pack of getAutoDetectPacks()) {
    const pattern = pack.detection_keywords ? new RegExp(pack.detection_keywords) : null;
    if ((pattern && pattern.test(joined)) || (pack.detect_if_amount_mapped && mapping.amount)) {
      templateId = pack.id;
      break;
    }
  }

  const unmatched_headers = normalizedHeaders
    .map((h) => h.raw)
    .filter((h) => !matchedHeaders.has(h));

  return {
    templateId,
    confidence: TEMPLATE_CONFIDENCE[templateId] ?? 0.55,
    mapping,
    unmatched_headers,
  };
}

function normalizeJsonInput(data) {
  let parsed = data;
  if (typeof data === 'string') {
    try {
      parsed = JSON.parse(stripBom(data));
    } catch {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'Invalid JSON input data.' });
    }
  }
  let arr = null;
  if (Array.isArray(parsed)) arr = parsed;
  else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rows)) arr = parsed.rows;
  if (!arr) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'JSON input must be an array of row objects or { rows: [...] }.' });
  }
  const headerSet = new Set();
  for (const item of arr) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      for (const k of Object.keys(item)) {
        if (!k.startsWith('__sp_')) headerSet.add(k);
      }
    }
  }
  const headers = Array.from(headerSet);
  const rows = arr.map((item) => {
    const obj = {};
    for (const h of headers) {
      const v = item && typeof item === 'object' ? item[h] : '';
      obj[h] = v === null || v === undefined ? '' : String(v);
    }
    return obj;
  });
  return { headers, rows };
}

function detectFormat(data) {
  if (data instanceof Uint8Array) return 'xlsx';
  if (Array.isArray(data) || (data && typeof data === 'object')) return 'json';
  const trimmed = stripBom(String(data ?? '')).trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return 'json';
  const firstLines = trimmed.split(/\r?\n/).slice(0, 3);
  if (firstLines.length >= 2 && firstLines[0].includes('|') && /^[\s|:-]+$/.test(firstLines[1])) {
    return 'markdown';
  }
  const first = firstLines[0] || '';
  if (first.includes('\t') && !first.includes(',')) return 'tsv';
  return 'csv';
}

function isValidDateString(s) {
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s)) return true;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return true;
  return !Number.isNaN(Date.parse(s)) && /\d{4}/.test(s);
}

export function ingestNormalize(input = {}) {
  const maxRows = input.max_rows ?? TIERS.free.rowLimit;
  const maxBytes = input.max_bytes ?? TIERS.free.maxBytes;
  const strict = Boolean(input.strict);
  const numberLocale = input.number_locale || 'auto';

  if (input.pack_id !== undefined && input.pack_id !== null && input.pack_id !== '') {
    if (!getPack(input.pack_id)) {
      throw new SheetPressError('E_PACK_UNKNOWN', { error: `Unknown pack_id: ${input.pack_id}` });
    }
  }

  const byteLen = measureByteLength(input.data);
  if (input.data instanceof Uint8Array) {
    // Allow xlsx up to compressed 5 MB bound in ooxml reader only if caller raised max_bytes
    if (byteLen > maxBytes) {
      throw new SheetPressError('E_PAYLOAD_TOO_LARGE');
    }
  } else if (byteLen > maxBytes) {
    throw new SheetPressError('E_PAYLOAD_TOO_LARGE');
  }

  const fmt = !input.format || input.format === 'auto'
    ? detectFormat(input.data)
    : String(input.format).toLowerCase();

  let parsed;
  let inputSha256;
  let activeSheet = null;
  let sheetNames = null;
  if (fmt === 'xlsx') {
    let bytes = input.data;
    if (typeof bytes === 'string') {
      try {
        const bin = atob(bytes);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        bytes = arr;
      } catch {
        throw new SheetPressError('E_INVALID_INPUT', { error: 'Invalid base64 XLSX input.' });
      }
    }
    inputSha256 = sha256Hex(bytes);
    parsed = readXlsxFirstSheet(bytes, { sheetName: input.sheet_name });
    activeSheet = parsed.active_sheet || parsed.sheetName || null;
    sheetNames = Array.isArray(parsed.sheet_names) ? parsed.sheet_names : null;
  } else {
    inputSha256 = input.data instanceof Uint8Array || typeof input.data === 'string'
      ? sha256Hex(input.data)
      : sha256Hex(JSON.stringify(input.data ?? ''));
    if (fmt === 'json') {
      parsed = normalizeJsonInput(input.data);
    } else if (fmt === 'markdown') {
      parsed = parseMarkdownTable(String(input.data ?? ''));
    } else if (fmt === 'tsv') {
      parsed = parseDelimited(String(input.data ?? ''), '\t');
    } else if (fmt === 'csv') {
      parsed = parseDelimited(String(input.data ?? ''), ',');
    } else {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Unsupported format: ${fmt}` });
    }
  }

  if (parsed.rows.length > maxRows) {
    throw new SheetPressError('E_ROW_LIMIT', {
      error: `Row count ${parsed.rows.length} exceeds limit ${maxRows}.`,
    });
  }

  const detected = autoDetectPackAndMapping(parsed.headers, parsed.rows[0] || {});
  const chosenPackId = input.pack_id ? String(input.pack_id).trim().toLowerCase() : detected.templateId;
  const pack = getPack(chosenPackId);
  const issues = [];
  let hasCjk = containsCjk(parsed.headers.join(' '));
  const seenDocIds = new Set();
  const errorRows = new Set();

  for (let r = 0; r < parsed.rows.length; r++) {
    const row = parsed.rows[r];
    for (const h of parsed.headers) {
      const val = String(row[h] ?? '');
      if (containsCjk(val)) hasCjk = true;
      if (isFormulaTrigger(val)) {
        issues.push({
          row_index: r,
          field: h,
          severity: 'warning',
          code: 'FORMULA_PREFIX',
          message: `Cell starts with spreadsheet formula trigger character.`,
        });
      }
    }

    if (detected.mapping.recipient_email) {
      const emailCol = detected.mapping.recipient_email;
      const ev = String(row[emailCol] ?? '').trim();
      if (ev && !EMAIL_RE.test(ev)) {
        errorRows.add(r);
        issues.push({
          row_index: r,
          field: emailCol,
          severity: 'error',
          code: 'INVALID_EMAIL',
          message: `Invalid email address: ${ev}`,
        });
      }
    }

    if (detected.mapping.date) {
      const dateCol = detected.mapping.date;
      const dv = String(row[dateCol] ?? '').trim();
      if (dv && !isValidDateString(dv)) {
        issues.push({
          row_index: r,
          field: dateCol,
          severity: 'warning',
          code: 'INVALID_DATE',
          message: `Unrecognized date format: ${dv}`,
        });
      }
    }

    if (detected.mapping.amount) {
      const amtCol = detected.mapping.amount;
      const av = String(row[amtCol] ?? '').trim().replace(/^[$€£₩¥\s]+/, '');
      if (strict && numberLocale === 'auto' && AMBIGUOUS_LOCALE_NUM_RE.test(av)) {
        errorRows.add(r);
        issues.push({
          row_index: r,
          field: amtCol,
          severity: 'error',
          code: 'E_AMBIGUOUS_NUMBER',
          message: `Ambiguous thousands/decimal separator: ${av}`,
        });
      }
    }

    if (detected.mapping.doc_number) {
      const idCol = detected.mapping.doc_number;
      const idVal = String(row[idCol] ?? '').trim();
      if (idVal) {
        if (seenDocIds.has(idVal)) {
          issues.push({
            row_index: r,
            field: idCol,
            severity: 'warning',
            code: 'DUPLICATE_KEY',
            message: `Duplicate document identifier: ${idVal}`,
          });
        } else {
          seenDocIds.add(idVal);
        }
      }
    }

    if (pack && Array.isArray(pack.required_fields)) {
      for (const reqKey of pack.required_fields) {
        const col = detected.mapping[reqKey];
        if (!col || !String(row[col] ?? '').trim()) {
          errorRows.add(r);
          issues.push({
            row_index: r,
            field: col || reqKey,
            severity: 'error',
            code: 'MISSING_REQUIRED',
            message: `Missing required field for ${pack.id}: ${reqKey}`,
          });
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    ok: true,
    format: fmt,
    input_sha256: inputSha256,
    ...(activeSheet ? { active_sheet: activeSheet } : {}),
    ...(sheetNames ? { sheet_names: sheetNames } : {}),
    detected_pack: chosenPackId,
    confidence: input.pack_id ? 1.0 : detected.confidence,
    mapping: detected.mapping,
    headers: parsed.headers,
    normalized_rows: parsed.rows,
    issues,
    stats: {
      row_count: parsed.rows.length,
      valid_rows: parsed.rows.length - errorRows.size,
      error_count: errorCount,
      warning_count: warningCount,
      has_cjk: hasCjk,
      unmatched_headers: detected.unmatched_headers,
    },
  };
}
