import { SheetPressError } from './errors.js';
import { getPack } from './packs/index.js';
import { containsCjk } from './ingest.js';
import {
  resolveStyle,
  learnStyleFeedback,
  validateLogoDataUri,
  MAX_FOOTER_CHARS,
  MAX_SIGNATURE_CHARS,
  MAX_SEAL_CHARS,
} from './style.js';

const HEADLESS_CSP_CONTENT = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;";
const STRICT_NUMERIC_DISPLAY_RE = /^[$\u20AC\u00A3\u20A9\u00A5+\-]?[\d,]+(?:\.\d+)?%?$/;

function isInternalDisplayKey(key) {
  return (
    key.startsWith('__sp_') ||
    key.startsWith('__calc_rounding_residual') ||
    key === '__calc_source_row_index'
  );
}

export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFileName(raw) {
  const cleaned = String(raw || 'document')
    .replace(/[\x00-\x1F\x7F/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = (cleaned || 'document').replace(/\.pdf$/i, '').slice(0, 110).trim();
  return `${base || 'document'}.pdf`;
}

function findMappedEntry(rowMap, pack, fieldKey) {
  if (!rowMap || typeof rowMap !== 'object') return null;
  const aliases = pack?.header_aliases?.[fieldKey] || [];
  const keys = Object.keys(rowMap).filter((k) => !isInternalDisplayKey(k));
  // Pass 1: exact case-insensitive match across all aliases before any substring fallback.
  for (const alias of aliases) {
    const aLower = alias.toLowerCase();
    for (const k of keys) {
      if (k.toLowerCase() === aLower) {
        const v = rowMap[k];
        if (v !== '' && v !== null && v !== undefined) return { key: k, value: String(v) };
      }
    }
  }
  // Pass 2: token-safe match for short ASCII aliases (e.g. "no", "id"); substring for >=4 chars.
  // Skip __calc_* keys during substring fallback so __calc_subtotal never shadows total/amount.
  for (const alias of aliases) {
    const aLower = alias.toLowerCase();
    const isShortAscii = /^[a-z0-9]{1,3}$/.test(aLower);
    const tokenRe = isShortAscii
      ? new RegExp(`(^|[^a-z0-9])${aLower}([^a-z0-9]|$)`)
      : null;
    for (const k of keys) {
      if (k.startsWith('__calc_')) continue;
      const kLower = k.toLowerCase();
      const matched = tokenRe ? tokenRe.test(kLower) : (aLower.length >= 4 && kLower.includes(aLower));
      if (matched) {
        const v = rowMap[k];
        if (v !== '' && v !== null && v !== undefined) return { key: k, value: String(v) };
      }
    }
  }
  if (fieldKey === 'amount') {
    for (const calcAmtKey of ['__calc_allocated_total', '__calc_total']) {
      if (Object.prototype.hasOwnProperty.call(rowMap, calcAmtKey)) {
        const v = rowMap[calcAmtKey];
        if (v !== '' && v !== null && v !== undefined) return { key: calcAmtKey, value: String(v) };
      }
    }
  }
  return null;
}

function findMappedValue(rowMap, pack, fieldKey, fallback = '') {
  const entry = findMappedEntry(rowMap, pack, fieldKey);
  return entry ? entry.value : fallback;
}

function buildDensityPadding(density) {
  if (density === 'airy') return { card: '30px', cellV: '12px', cellH: '14px', gap: '20px' };
  if (density === 'compact') return { card: '16px', cellV: '6px', cellH: '9px', gap: '10px' };
  return { card: '24px', cellV: '9px', cellH: '12px', gap: '14px' };
}

function buildSealHtml(sealText, primaryHex, theme) {
  if (!sealText) return '';
  const safe = escapeHtml(String(sealText).slice(0, MAX_SEAL_CHARS));
  const color = theme === 'classic' ? '#7C2D12' : primaryHex;
  return (
    `<span style="display:inline-block;padding:5px 8px;border:1px solid ${color};` +
    `color:${color};font-size:10px;font-weight:700;letter-spacing:0.12em;margin-left:10px;">${safe}</span>`
  );
}

function buildOuterWrapper(theme, archetype, primaryHex, ruleColor, paperColor, surfaceColor, cardPad) {
  if (theme === 'classic') {
    return {
      outer: `border:1px solid ${primaryHex};padding:6px;background:${surfaceColor};`,
      inner: `border:1px solid ${ruleColor};padding:${cardPad};background:${paperColor};`,
    };
  }
  if (archetype === 'placard') {
    return {
      outer: `border:1px solid ${primaryHex};padding:6px;background:${paperColor};`,
      inner: `border:1px solid ${ruleColor};padding:${cardPad};background:${paperColor};`,
    };
  }
  if (theme === 'futuristic') {
    return {
      outer: `border:1px solid ${primaryHex};background:${paperColor};`,
      inner: `padding:${cardPad};background:${paperColor};`,
    };
  }
  if (theme === 'minimal') {
    return {
      outer: `border-top:2px solid #111111;border-bottom:1px solid #111111;background:#FFFFFF;`,
      inner: `padding:${cardPad} 4px;background:#FFFFFF;`,
    };
  }
  return {
    outer: `border:1px solid ${primaryHex};background:${paperColor};`,
    inner: `padding:${cardPad};background:${paperColor};`,
  };
}

function buildFuturisticCornerRule(accent) {
  return (
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:8px;"><tr>' +
    `<td style="font-size:9px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:${accent};letter-spacing:0.14em;">+— SPEC // SHEETPRESS KERNEL</td>` +
    `<td style="text-align:right;font-size:9px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:${accent};letter-spacing:0.14em;">DETERMINISTIC LAYOUT —+</td>` +
    '</tr></table>'
  );
}

function renderKeyValueRows(rowMap, pad, tokens, zebraTint, skipKeys = null) {
  const keys = Object.keys(rowMap || {});
  let html = '';
  let idx = 0;
  for (const k of keys) {
    if (isInternalDisplayKey(k)) continue;
    if (skipKeys && skipKeys.has(k)) continue;
    const raw = rowMap[k];
    if (raw === '' || raw === null || raw === undefined) continue;
    const str = String(raw);
    const isNum = STRICT_NUMERIC_DISPLAY_RE.test(str.trim());
    const bg = zebraTint === 'subtle' && idx % 2 === 1 ? tokens.subtleRow : tokens.paper;
    html +=
      `<tr style="background:${bg};">` +
      `<td style="padding:${pad.cellV} ${pad.cellH};border-bottom:1px solid ${tokens.rule};font-size:11px;font-weight:600;color:${tokens.muted};width:36%;font-family:${tokens.fontBody};">${escapeHtml(k)}</td>` +
      `<td style="padding:${pad.cellV} ${pad.cellH};border-bottom:1px solid ${tokens.rule};font-size:12px;color:${tokens.ink};font-family:${tokens.fontBody};font-variant-numeric:tabular-nums;text-align:${isNum ? 'right' : 'left'};">${escapeHtml(str)}</td>` +
      '</tr>';
    idx++;
  }
  return html;
}

function renderRollupLineItemsBlock(rowMap, pad, tokens, primaryHex, zebraTint, scale, skipHeaderKeys) {
  const items = Array.isArray(rowMap?.__sp_line_items) ? rowMap.__sp_line_items : [];
  if (items.length === 0) return '';
  const meta = rowMap?.__sp_rollup_meta || {};
  const fz = (base) => `${(base * scale).toFixed(1)}px`;
  const groupKeyNorms = new Set(
    (Array.isArray(meta.group_keys) ? meta.group_keys : [])
      .map((k) => String(k || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const omitLower = new Set(groupKeyNorms);
  if (skipHeaderKeys) {
    for (const k of skipHeaderKeys) {
      if (k) omitLower.add(String(k).trim().toLowerCase());
    }
  }

  const businessCols = [];
  const seenCols = new Set();
  let hasComputedLineAmt = false;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(item, '__calc_total')) hasComputedLineAmt = true;
    for (const k of Object.keys(item)) {
      if (k.startsWith('__sp_') || k.startsWith('__calc_')) continue;
      if (omitLower.has(k.trim().toLowerCase()) || seenCols.has(k)) continue;
      seenCols.add(k);
      businessCols.push(k);
    }
  }
  if (businessCols.length === 0) {
    for (const k of Object.keys(items[0] || {})) {
      if (!k.startsWith('__sp_') && !k.startsWith('__calc_')) businessCols.push(k);
    }
  }

  const hasExplicitAmountCol = businessCols.some((c) => /\b(total|amount)\b|합계|금액|총액/i.test(c));
  const cols = hasComputedLineAmt && !hasExplicitAmountCol
    ? [...businessCols.map((c) => ({ key: c, label: c })), { key: '__calc_total', label: 'Amount' }]
    : businessCols.map((c) => ({ key: c, label: c }));

  const colAlign = {};
  for (const col of cols) {
    const nonEmpty = items.map((r) => String(r?.[col.key] ?? '').trim()).filter((v) => v !== '');
    colAlign[col.key] = (nonEmpty.length > 0 && nonEmpty.every((v) => STRICT_NUMERIC_DISPLAY_RE.test(v))) ? 'right' : 'left';
  }

  const headHtml = cols.map((col) => (
    `<th style="padding:${pad.cellV} ${pad.cellH};border-top:1.5px solid ${tokens.ink};border-bottom:1px solid ${tokens.ink};font-size:${fz(10.5)};font-weight:700;color:${tokens.ink};text-align:${colAlign[col.key]};font-family:${tokens.fontMeta};">${escapeHtml(col.label)}</th>`
  )).join('');

  const rowsHtml = items.map((item, rIdx) => {
    const bg = zebraTint === 'subtle' && rIdx % 2 === 1 ? tokens.subtleRow : tokens.paper;
    const tds = cols.map((col) => {
      const val = String(item?.[col.key] ?? '');
      const align = STRICT_NUMERIC_DISPLAY_RE.test(val.trim()) ? 'right' : colAlign[col.key];
      return `<td style="padding:${pad.cellV} ${pad.cellH};border-bottom:1px solid ${tokens.rule};font-size:${fz(11.5)};color:${tokens.ink};font-variant-numeric:tabular-nums;text-align:${align};font-family:${tokens.fontBody};">${escapeHtml(val)}</td>`;
    }).join('');
    return `<tr style="background:${bg};">${tds}</tr>`;
  }).join('');

  const truncNote = Number(meta.truncated_lines) > 0
    ? `<tr><td colspan="${Math.max(1, cols.length)}" style="padding:6px ${pad.cellH};font-size:${fz(10)};color:${tokens.muted};font-family:${tokens.fontMeta};">+ ${Number(meta.truncated_lines)} additional lines audited in totals</td></tr>`
    : '';

  const effTotals = meta.allocated_totals
    ? {
        gross: meta.totals?.gross,
        discount: meta.totals?.discount,
        subtotal: meta.allocated_totals.subtotal,
        tax: meta.allocated_totals.tax,
        grand_total: meta.allocated_totals.grand_total,
      }
    : (meta.totals || null);

  let summaryRows = '';
  if (effTotals) {
    const pairs = [];
    if (effTotals.discount && !/^0(?:\.0+)?$/.test(String(effTotals.discount))) {
      if (effTotals.gross) pairs.push(['Gross', effTotals.gross, false]);
      pairs.push(['Discount', `-${effTotals.discount}`, false]);
    }
    if (effTotals.subtotal !== undefined) pairs.push(['Subtotal', effTotals.subtotal, false]);
    if (effTotals.tax !== undefined) pairs.push(['Tax', effTotals.tax, false]);
    if (effTotals.grand_total !== undefined) pairs.push(['Total', effTotals.grand_total, true]);
    summaryRows = pairs.map(([label, val, bold]) => (
      `<tr>` +
      `<td style="padding:5px ${pad.cellH};text-align:right;font-size:${fz(bold ? 11.5 : 10.5)};font-weight:${bold ? '700' : '600'};color:${bold ? tokens.ink : tokens.muted};font-family:${tokens.fontMeta};${bold ? `border-top:1px solid ${primaryHex};` : ''}">${escapeHtml(label)}</td>` +
      `<td style="padding:5px ${pad.cellH};text-align:right;width:28%;font-size:${fz(bold ? 12.5 : 11)};font-weight:${bold ? '700' : '500'};color:${tokens.ink};font-variant-numeric:tabular-nums;font-family:${tokens.fontBody};${bold ? `border-top:1px solid ${primaryHex};` : ''}">${escapeHtml(val)}</td>` +
      `</tr>`
    )).join('');
  }

  return (
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:${pad.gap};border-collapse:collapse;border-bottom:1.5px solid ${tokens.ink};">` +
    `<thead><tr>${headHtml}</tr></thead><tbody>${rowsHtml}${truncNote}</tbody></table>` +
    (summaryRows
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px;border-collapse:collapse;"><tbody>${summaryRows}</tbody></table>`
      : '')
  );
}

function renderBriefSection(brief, pad, tokens, primaryHex, zebraTint, scale, isCjk = false) {
  const kpis = Array.isArray(brief.kpis) ? brief.kpis : [];
  const highlights = Array.isArray(brief.highlights) ? brief.highlights : [];
  const rows = Array.isArray(brief.rows) ? brief.rows : [];
  const fz = (base) => `${(base * scale).toFixed(1)}px`;

  let kpiHtml = '';
  if (kpis.length > 0) {
    const widthPct = Math.floor(100 / Math.min(kpis.length, 4));
    const cells = kpis.slice(0, 4).map((k) => (
      `<td style="width:${widthPct}%;padding:12px 14px;background:${tokens.surface};border-top:2px solid ${primaryHex};border-bottom:1px solid ${tokens.rule};vertical-align:top;">` +
        `<div style="font-size:${fz(9.5)};font-weight:700;letter-spacing:0.1em;color:${tokens.muted};font-family:${tokens.fontMeta};">${escapeHtml(k.label)}</div>` +
        `<div style="font-size:${fz(20)};font-weight:700;color:${tokens.ink};font-variant-numeric:tabular-nums;margin-top:4px;font-family:${tokens.fontHeading};">${escapeHtml(k.value)}</div>` +
        (k.delta ? `<div style="font-size:${fz(10.5)};font-weight:600;color:${tokens.accent};font-variant-numeric:tabular-nums;margin-top:2px;">${escapeHtml(k.delta)}</div>` : '') +
      '</td>'
    )).join('');
    kpiHtml = `<table role="presentation" width="100%" cellspacing="6" cellpadding="0" style="margin:${pad.gap} -6px;"><tr>${cells}</tr></table>`;
  }

  let hlHtml = '';
  if (highlights.length > 0) {
    const heading = isCjk ? '핵심 요약' : 'KEY TAKEAWAYS';
    const items = highlights.map((h) => `<li style="margin-bottom:4px;font-size:${fz(11.5)};color:${tokens.ink};line-height:1.5;">${escapeHtml(h)}</li>`).join('');
    hlHtml = `<div style="margin:${pad.gap} 0;padding:12px 14px;border-top:1px solid ${tokens.rule};border-bottom:1px solid ${tokens.rule};background:${tokens.surface};"><div style="font-size:${fz(9.5)};font-weight:700;letter-spacing:0.12em;color:${primaryHex};margin-bottom:6px;font-family:${tokens.fontMeta};">${heading}</div><ul style="margin:0;padding-left:18px;">${items}</ul></div>`;
  }

  let tableHtml = '';
  if (rows.length > 0) {
    const cols = Object.keys(rows[0]).filter((c) => !isInternalDisplayKey(c));
    const colAlign = {};
    for (const c of cols) {
      const nonEmpty = rows.map((r) => String(r[c] ?? '').trim()).filter((v) => v !== '');
      colAlign[c] = (nonEmpty.length > 0 && nonEmpty.every((v) => STRICT_NUMERIC_DISPLAY_RE.test(v))) ? 'right' : 'left';
    }
    const headCells = cols.map((c) => (
      `<th style="padding:${pad.cellV} ${pad.cellH};border-top:1.5px solid ${tokens.ink};border-bottom:1px solid ${tokens.ink};font-size:${fz(10.5)};font-weight:700;color:${tokens.ink};text-align:${colAlign[c]};font-family:${tokens.fontMeta};">${escapeHtml(c)}</th>`
    )).join('');
    const bodyRows = rows.map((r, rIdx) => {
      const bg = zebraTint === 'subtle' && rIdx % 2 === 1 ? tokens.subtleRow : tokens.paper;
      const tds = cols.map((c) => {
        const val = String(r[c] ?? '');
        const align = STRICT_NUMERIC_DISPLAY_RE.test(val.trim()) ? 'right' : 'left';
        return `<td style="padding:${pad.cellV} ${pad.cellH};border-bottom:1px solid ${tokens.rule};font-size:${fz(11.5)};color:${tokens.ink};font-variant-numeric:tabular-nums;text-align:${align};font-family:${tokens.fontBody};">${escapeHtml(val)}</td>`;
      }).join('');
      return `<tr style="background:${bg};">${tds}</tr>`;
    }).join('');
    tableHtml = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:${pad.gap};border-collapse:collapse;border-bottom:1.5px solid ${tokens.ink};"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  }

  return kpiHtml + hlHtml + tableHtml;
}

function buildSingleInnerCard({ pack, rowMap, brief, style, isFree, options, warnings }) {
  const { tokens, theme, primary_hex: primaryHex, accent_hex: accentHex, density, scale } = style;
  const pad = buildDensityPadding(density);
  const fz = (base) => `${(base * scale).toFixed(1)}px`;
  const headlessCsp = Boolean(options.headless_csp);

  let logoSrc = '';
  if (style.logo_data_uri) {
    const check = validateLogoDataUri(style.logo_data_uri);
    if (!check.ok) {
      throw new SheetPressError('E_INVALID_INPUT', { error: check.error });
    }
    logoSrc = check.value;
  } else if (style.logo_https_url) {
    if (headlessCsp) {
      if (!warnings.includes('LOGO_SKIPPED_HEADLESS_CSP')) warnings.push('LOGO_SKIPPED_HEADLESS_CSP');
    } else if (options.allow_remote_logo && /^https:\/\/[^\s"'<>]+$/i.test(String(style.logo_https_url))) {
      logoSrc = String(style.logo_https_url);
    }
  }

  const brandName = escapeHtml(style.organization || findMappedValue(rowMap, pack, 'organization', 'SheetPress'));
  const logoHtml = logoSrc
    ? `<img src="${escapeHtml(logoSrc)}" alt="Logo" style="max-height:34px;max-width:140px;display:block;border:0;" />`
    : `<span style="display:inline-block;padding:4px 9px;border:1px solid ${primaryHex};font-size:${fz(10.5)};font-weight:700;letter-spacing:0.08em;color:${primaryHex};font-family:${tokens.fontMeta};">${brandName}</span>`;

  const titleRaw = brief?.title || options.document_title || pack.title.en;
  const docTitle = escapeHtml(titleRaw);
  const recipient = escapeHtml(findMappedValue(rowMap, pack, 'recipient_name', ''));
  const docNumber = escapeHtml(findMappedValue(rowMap, pack, 'doc_number', ''));
  const docDate = escapeHtml(brief?.period || findMappedValue(rowMap, pack, 'date', new Date().toISOString().slice(0, 10)));
  const amount = escapeHtml(findMappedValue(rowMap, pack, 'amount', ''));
  const score = escapeHtml(findMappedValue(rowMap, pack, 'score', ''));
  const notesEntry = findMappedEntry(rowMap, pack, 'notes');
  const notes = escapeHtml(notesEntry ? notesEntry.value : '');
  const signature = escapeHtml(String(style.signature_text || '').slice(0, MAX_SIGNATURE_CHARS));
  const WATERMARK = 'Generated with SheetPress';
  const customFooter = String(style.footer_text || '').trim();
  const rawFooter = isFree
    ? (customFooter.includes(WATERMARK)
        ? customFooter.slice(0, MAX_FOOTER_CHARS)
        : (customFooter
            ? `${customFooter.slice(0, Math.max(0, MAX_FOOTER_CHARS - WATERMARK.length - 3))} · ${WATERMARK}`
            : WATERMARK))
    : customFooter.slice(0, MAX_FOOTER_CHARS);
  const footerText = escapeHtml(rawFooter);
  const isBriefCjk = Boolean(brief && containsCjk(JSON.stringify(brief)));

  const wrapper = buildOuterWrapper(theme, pack.layout_archetype, primaryHex, tokens.rule, tokens.paper, tokens.surface, pad.card);
  const headerBanner = theme === 'futuristic'
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${primaryHex};margin-bottom:${pad.gap};"><tr>` +
        `<td style="padding:12px 16px;color:#FFFFFF;font-size:${fz(10)};letter-spacing:0.16em;font-family:${tokens.fontMeta};">${escapeHtml(pack.eyebrow)}</td>` +
        `<td style="padding:12px 16px;color:#E5E0F5;text-align:right;font-size:${fz(10)};font-family:${tokens.fontMeta};font-variant-numeric:tabular-nums;">${docDate}</td>` +
      '</tr></table>'
    : '';

  let highlightBlock = '';
  if (pack.id === 'certificate') {
    highlightBlock =
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:${pad.gap} 0;border:1px solid ${tokens.rule};background:${tokens.surface};"><tr><td style="padding:26px;text-align:center;">` +
      `<div style="font-size:${fz(9.5)};letter-spacing:0.16em;color:${accentHex};font-weight:700;font-family:${tokens.fontMeta};">THIS CERTIFIES THAT</div>` +
      `<div style="font-size:${fz(24)};font-weight:700;color:${tokens.ink};margin-top:8px;font-family:${tokens.fontHeading};">${recipient || 'Recipient'}</div>` +
      `<div style="font-size:${fz(12)};color:${tokens.muted};margin-top:10px;font-family:${tokens.fontBody};">has successfully completed the listed requirements.</div>` +
      '</td></tr></table>';
  } else if ((pack.id === 'invoice' || pack.id === 'quote' || pack.id === 'receipt') && amount) {
    const label = pack.id === 'quote' ? 'ESTIMATED TOTAL' : (pack.id === 'receipt' ? 'AMOUNT PAID' : 'TOTAL DUE');
    highlightBlock =
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:${pad.gap} 0;border-top:2px solid ${primaryHex};border-bottom:1px solid ${tokens.ink};background:${tokens.surface};"><tr>` +
      `<td style="padding:12px 14px;font-size:${fz(10.5)};font-weight:700;letter-spacing:0.08em;color:${tokens.muted};font-family:${tokens.fontMeta};">${label}</td>` +
      `<td style="padding:12px 14px;text-align:right;font-size:${fz(20)};font-weight:700;color:${tokens.ink};font-variant-numeric:tabular-nums;font-family:${tokens.fontHeading};">${amount}</td>` +
      '</tr></table>';
  } else if (pack.id === 'score_report' && score) {
    highlightBlock =
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:${pad.gap} 0;border-top:1.5px solid ${primaryHex};border-bottom:1px solid ${tokens.rule};background:${tokens.surface};"><tr>` +
      `<td style="padding:12px 14px;font-size:${fz(10.5)};font-weight:700;color:${tokens.muted};font-family:${tokens.fontMeta};">PRIMARY SCORE</td>` +
      `<td style="padding:12px 14px;text-align:right;font-size:${fz(20)};font-weight:700;color:${primaryHex};font-variant-numeric:tabular-nums;font-family:${tokens.fontHeading};">${score}</td>` +
      '</tr></table>';
  } else if (pack.id === 'event_ticket') {
    highlightBlock =
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:${pad.gap} 0;border:1px dashed ${primaryHex};background:${tokens.surface};"><tr>` +
      `<td style="padding:14px;"><div style="font-size:${fz(9.5)};font-weight:700;letter-spacing:0.12em;color:${accentHex};font-family:${tokens.fontMeta};">PASS HOLDER</div><div style="font-size:${fz(18)};font-weight:700;color:${tokens.ink};margin-top:4px;font-family:${tokens.fontHeading};">${recipient || 'Guest'}</div></td>` +
      `<td style="padding:14px;text-align:right;width:32%;"><div style="font-size:${fz(9.5)};font-weight:700;color:${tokens.muted};font-family:${tokens.fontMeta};">PASS NO</div><div style="font-size:${fz(15)};font-weight:700;color:${tokens.ink};font-variant-numeric:tabular-nums;margin-top:4px;">${docNumber || '001'}</div></td>` +
      '</tr></table>';
  }

  const skipKeys = notesEntry && !brief ? new Set([notesEntry.key]) : null;
  const hasRollupLines = !brief && Array.isArray(rowMap?.__sp_line_items) && rowMap.__sp_line_items.length > 0;
  let mainBody;
  if (brief) {
    mainBody = renderBriefSection(brief, pad, tokens, primaryHex, style.zebra_tint, scale, isBriefCjk);
  } else if (hasRollupLines) {
    const headerMappedKeys = new Set();
    for (const fk of ['recipient_name', 'recipient_email', 'doc_number', 'date', 'organization', 'notes']) {
      const ent = findMappedEntry(rowMap, pack, fk);
      if (ent?.key) headerMappedKeys.add(ent.key);
    }
    mainBody = highlightBlock + renderRollupLineItemsBlock(rowMap, pad, tokens, primaryHex, style.zebra_tint, scale, headerMappedKeys);
  } else {
    mainBody = highlightBlock +
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:${pad.gap};border-top:1.5px solid ${tokens.ink};border-bottom:1.5px solid ${tokens.ink};border-collapse:collapse;">` +
      renderKeyValueRows(rowMap, pad, tokens, style.zebra_tint, skipKeys) +
      '</table>';
  }

  const noteBlock = notes && !brief
    ? `<div style="margin-top:${pad.gap};padding:10px 12px;border-top:1px solid ${tokens.rule};border-bottom:1px solid ${tokens.rule};background:${tokens.surface};font-size:${fz(11)};color:${tokens.muted};line-height:1.5;font-family:${tokens.fontBody};">${notes}</div>`
    : '';

  const sealHtml = buildSealHtml(style.seal_stamp_text, primaryHex, theme);
  const sigBlock = (signature || sealHtml)
    ? `<div style="margin-top:20px;text-align:right;font-family:${tokens.fontBody};">` +
      (signature ? `<span style="display:inline-block;border-top:1px solid ${tokens.ink};padding-top:6px;min-width:150px;font-size:${fz(11)};font-weight:600;color:${tokens.ink};">${signature}</span>` : '') +
      sealHtml +
      '</div>'
    : '';

  const footerHtml = footerText
    ? `<div style="margin-top:20px;padding-top:9px;border-top:1px solid ${tokens.rule};font-size:${fz(9.5)};color:${tokens.muted};letter-spacing:0.04em;text-align:right;font-family:${tokens.fontMeta};">${footerText}</div>`
    : '';

  const topTitleBlock =
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-bottom:1.5px solid ${primaryHex};padding-bottom:12px;"><tr>` +
    `<td style="vertical-align:top;">${logoHtml}</td>` +
    `<td style="text-align:right;vertical-align:top;">` +
    `<div style="font-size:${fz(9.5)};font-weight:700;letter-spacing:0.14em;color:${accentHex};font-family:${tokens.fontMeta};">${escapeHtml(pack.eyebrow)}</div>` +
    `<div style="font-size:${fz(21)};font-weight:700;color:${tokens.ink};margin-top:2px;font-family:${tokens.fontHeading};">${docTitle}</div>` +
    (brief?.subtitle ? `<div style="font-size:${fz(11)};color:${tokens.muted};margin-top:2px;">${escapeHtml(brief.subtitle)}</div>` : '') +
    '</td></tr></table>';

  const metaStrip =
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:10px;font-size:${fz(11)};color:${tokens.muted};font-family:${tokens.fontMeta};"><tr>` +
    `<td>${recipient ? `<strong>To:</strong> ${recipient}` : ''}</td>` +
    `<td style="text-align:right;font-variant-numeric:tabular-nums;">${docNumber ? `<strong>No:</strong> ${docNumber} &nbsp;|&nbsp; ` : ''}<strong>Date:</strong> ${docDate}</td>` +
    '</tr></table>';

  const cardHtml =
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:720px;margin:0 auto;${wrapper.outer}">` +
    `<tr><td style="${wrapper.inner}">` +
    (theme === 'futuristic' ? buildFuturisticCornerRule(accentHex) : '') +
    headerBanner +
    topTitleBlock +
    metaStrip +
    mainBody +
    noteBlock +
    sigBlock +
    footerHtml +
    '</td></tr></table>';

  const suggestedName = sanitizeFileName(
    recipient ? `${recipient}-${pack.id}` : `${pack.id}-${docNumber || 'doc'}`
  );
  return { cardHtml, suggestedName };
}

function wrapHtmlDocument(bodyHtml, { headlessCsp, cjkFontDataUri, hasCjk, fontBody }) {
  const cspMeta = headlessCsp
    ? `<meta http-equiv="Content-Security-Policy" content="${HEADLESS_CSP_CONTENT}" />`
    : '';
  const hasFont = Boolean(hasCjk && cjkFontDataUri && /^data:font\/woff2;base64,[A-Za-z0-9+/=]+$/i.test(cjkFontDataUri));
  const fontFace = hasFont
    ? `@font-face{font-family:SheetPressCJK;src:url("${cjkFontDataUri}") format("woff2");font-weight:400 700;font-display:block;}body{font-family:SheetPressCJK,${fontBody};}`
    : '';
  const renderedBody = hasFont
    ? bodyHtml.replace(/font-family:\s*(?!["']?SheetPressCJK\b)/g, 'font-family:SheetPressCJK, ')
    : bodyHtml;
  const bodyFont = hasFont ? `SheetPressCJK, ${fontBody}` : fontBody;
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8" />' +
    cspMeta +
    `<style>@page{size:A4;margin:14mm;}@media print{body{padding:0!important;}}${fontFace}</style>` +
    `</head><body style="margin:0;padding:18px;background:#FFFFFF;font-family:${bodyFont};color:#14201B;">` +
    renderedBody +
    '</body></html>'
  );
}

export function renderThemePreviewMatrix({ pack_id = 'invoice', row, brief, options = {} } = {}) {
  const pack = getPack(pack_id) || getPack('row_summary');
  const sampleRow = brief ? null : (row || pack.sample_rows[0] || {});
  const previewThemes = ['classic', 'modern', 'futuristic'];
  const warnings = [];
  const hasCjk = containsCjk(JSON.stringify(brief || sampleRow || {}));

  const cells = previewThemes.map((t) => {
    const style = resolveStyle({ pack, theme: t, options });
    const { cardHtml } = buildSingleInnerCard({
      pack,
      rowMap: sampleRow,
      brief,
      style,
      isFree: false,
      options: { ...options, headless_csp: true },
      warnings,
    });
    return (
      '<td style="width:33.33%;vertical-align:top;padding:8px;">' +
        `<div style="font-size:10px;font-weight:700;letter-spacing:0.14em;color:${style.primary_hex};margin-bottom:6px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(style.tokens.label)}</div>` +
        cardHtml +
      '</td>'
    );
  }).join('');

  const html = wrapHtmlDocument(
    '<div style="max-width:1280px;margin:0 auto;">' +
      '<div style="text-align:center;font-size:13px;font-weight:700;letter-spacing:0.08em;color:#14201B;margin-bottom:14px;">SHEETPRESS STYLE DNA — 3-WAY PREVIEW</div>' +
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>${cells}</tr></table>` +
    '</div>',
    {
      headlessCsp: true,
      cjkFontDataUri: options.cjk_font_data_uri || '',
      hasCjk,
      fontBody: '-apple-system, BlinkMacSystemFont, Apple SD Gothic Neo, Noto Sans KR, Arial, sans-serif',
    }
  );

  return { ok: true, html, themes: previewThemes };
}

export function renderDocumentHtml(input = {}) {
  const packId = input.pack_id || (input.brief ? 'executive_brief' : 'row_summary');
  const pack = getPack(packId);
  if (!pack) {
    throw new SheetPressError('E_PACK_UNKNOWN', { error: `Unknown pack_id: ${packId}` });
  }

  const opts = input.options || {};
  const isFree = opts.plan === 'free' || opts.branding_removed === false || (opts.plan === undefined && opts.branding_removed === undefined);
  const style = resolveStyle({ profile: input.style_profile, pack, theme: input.theme || 'auto', options: opts });
  const warnings = [];
  const mode = input.mode || 'per_row';

  let documents = [];
  let meteredCount = 1;

  if (pack.id === 'executive_brief' && input.brief) {
    const effectiveBrief = !Array.isArray(input.brief.rows) && Array.isArray(input.rows) && input.rows.length > 0
      ? { ...input.brief, rows: input.rows }
      : input.brief;
    const hasCjk = containsCjk(JSON.stringify(effectiveBrief));
    const { cardHtml, suggestedName } = buildSingleInnerCard({
      pack,
      rowMap: {},
      brief: effectiveBrief,
      style,
      isFree,
      options: opts,
      warnings,
    });
    const html = wrapHtmlDocument(cardHtml, {
      headlessCsp: Boolean(opts.headless_csp),
      cjkFontDataUri: opts.cjk_font_data_uri || '',
      hasCjk,
      fontBody: style.tokens.fontBody,
    });
    documents = [{ html, suggested_filename: suggestedName, template_id: pack.id, archetype: pack.layout_archetype, theme: style.theme, has_cjk: hasCjk }];
    meteredCount = 1;
  } else if (Array.isArray(input.rows) && input.rows.length === 0 && !input.row) {
    documents = [];
    meteredCount = 0;
    if (!warnings.includes('NO_MATCHING_ROWS')) warnings.push('NO_MATCHING_ROWS');
  } else {
    const rowList = Array.isArray(input.rows) && input.rows.length > 0
      ? input.rows
      : [input.row || pack.sample_rows[0] || {}];
    meteredCount = rowList.length;

    if (mode === 'combined_pdf') {
      let anyCjk = false;
      const fragments = rowList.map((r, idx) => {
        if (containsCjk(JSON.stringify(r))) anyCjk = true;
        const { cardHtml } = buildSingleInnerCard({ pack, rowMap: r, brief: null, style, isFree, options: opts, warnings });
        const pb = idx < rowList.length - 1 ? '<div style="page-break-after:always;height:1px;"></div>' : '';
        return cardHtml + pb;
      });
      const html = wrapHtmlDocument(fragments.join('\n'), {
        headlessCsp: Boolean(opts.headless_csp),
        cjkFontDataUri: opts.cjk_font_data_uri || '',
        hasCjk: anyCjk,
        fontBody: style.tokens.fontBody,
      });
      documents = [{
        html,
        suggested_filename: sanitizeFileName(`${pack.id}-batch-${rowList.length}`),
        template_id: pack.id,
        archetype: pack.layout_archetype,
        theme: style.theme,
        has_cjk: anyCjk,
      }];
    } else {
      documents = rowList.map((r) => {
        const hasCjk = containsCjk(JSON.stringify(r));
        const { cardHtml, suggestedName } = buildSingleInnerCard({ pack, rowMap: r, brief: null, style, isFree, options: opts, warnings });
        const html = wrapHtmlDocument(cardHtml, {
          headlessCsp: Boolean(opts.headless_csp),
          cjkFontDataUri: opts.cjk_font_data_uri || '',
          hasCjk,
          fontBody: style.tokens.fontBody,
        });
        return { html, suggested_filename: suggestedName, template_id: pack.id, archetype: pack.layout_archetype, theme: style.theme, has_cjk: hasCjk };
      });
    }
  }

  let updated_profile;
  if (input.reinforce && input.style_profile) {
    updated_profile = learnStyleFeedback(input.style_profile, {
      category: pack.category,
      pack_id: pack.id,
      theme: style.theme,
      reinforce: true,
    }).profile;
  }

  return {
    ok: true,
    documents,
    warnings,
    branding_removed: !isFree,
    metered_count: meteredCount,
    ...(updated_profile ? { updated_profile } : {}),
  };
}
