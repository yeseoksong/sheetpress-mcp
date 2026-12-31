import { SheetPressError, TIERS } from './errors.js';
import { getPack } from './packs/index.js';
import {
  CURRENCY_DP,
  MICRO_SCALE,
  parseMicroDecimal,
  mulRoundMicro,
  divRoundBigInt,
  roundScaled,
  formatMicroDecimal,
  bigIntSqrt,
  percentileLinearR7,
} from './decimal.js';

function resolveCurrencyDp(rules) {
  if (rules.currency_dp !== undefined && rules.currency_dp !== null) {
    const dp = Number(rules.currency_dp);
    if (!Number.isInteger(dp) || dp < 0 || dp > 6) {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'currency_dp must be an integer 0..6.' });
    }
    return dp;
  }
  const cur = String(rules.currency || 'USD').trim().toUpperCase();
  return CURRENCY_DP[cur] !== undefined ? CURRENCY_DP[cur] : 2;
}

function getCellOrNull(row, fieldName) {
  if (!fieldName || !Object.prototype.hasOwnProperty.call(row, fieldName)) return null;
  const v = row[fieldName];
  if (v === null || v === undefined || String(v).trim() === '') return null;
  return v;
}

function computeLine(row, lineFields, rules, dp, roundingMode, parseOpts) {
  const qtyRaw = getCellOrNull(row, lineFields.qty);
  const priceRaw = getCellOrNull(row, lineFields.unit_price);
  if (qtyRaw === null && priceRaw === null) {
    return null;
  }
  const qty = qtyRaw === null ? MICRO_SCALE : parseMicroDecimal(qtyRaw, parseOpts);
  const unitPrice = priceRaw === null ? 0n : parseMicroDecimal(priceRaw, parseOpts);
  const gross = mulRoundMicro(qty, unitPrice, dp, roundingMode);

  if (!rules.allow_negative_lines && gross < 0n) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'Negative line total disallowed unless allow_negative_lines is true.',
    });
  }

  const pctRaw = getCellOrNull(row, lineFields.discount_pct);
  const fixRaw = getCellOrNull(row, lineFields.discount_fixed);
  const discPct = pctRaw === null ? 0n : parseMicroDecimal(pctRaw, parseOpts);
  const discFixed = fixRaw === null ? 0n : roundScaled(parseMicroDecimal(fixRaw, parseOpts), dp, roundingMode);

  let afterDiscount = gross;
  let totalDiscount = 0n;
  if ((rules.discount_order || 'pct_then_fixed') === 'fixed_then_pct') {
    const afterFix = gross - discFixed;
    const pctAmt = divRoundBigInt(afterFix * discPct, 100n * MICRO_SCALE * (10n ** BigInt(6 - dp)), roundingMode) * (10n ** BigInt(6 - dp));
    afterDiscount = afterFix - pctAmt;
    totalDiscount = discFixed + pctAmt;
  } else {
    const pctAmt = divRoundBigInt(gross * discPct, 100n * MICRO_SCALE * (10n ** BigInt(6 - dp)), roundingMode) * (10n ** BigInt(6 - dp));
    afterDiscount = gross - pctAmt - discFixed;
    totalDiscount = pctAmt + discFixed;
  }

  const taxCfg = rules.tax || null;
  const taxRate = taxCfg && taxCfg.rate_pct !== undefined ? parseMicroDecimal(taxCfg.rate_pct, parseOpts) : 0n;
  const taxMode = taxCfg?.mode || 'exclusive';
  const taxScope = taxCfg?.scope || 'per_line';

  let net = afterDiscount;
  let tax = 0n;
  let total = afterDiscount;
  const unitFactor = 10n ** BigInt(6 - dp);

  if (taxRate > 0n && taxScope === 'per_line') {
    if (taxMode === 'inclusive') {
      const denom = (100n * MICRO_SCALE) + taxRate;
      net = divRoundBigInt(afterDiscount * 100n * MICRO_SCALE, denom * unitFactor, roundingMode) * unitFactor;
      tax = afterDiscount - net;
      total = afterDiscount;
    } else {
      tax = divRoundBigInt(afterDiscount * taxRate, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
      total = afterDiscount + tax;
    }
  }

  return { gross, discount: totalDiscount, afterDiscount, net, tax, total };
}

/**
 * Pure BigInt fixed-point deterministic calculation & audit engine.
 * Never mutates input rows; writes computed outputs under `__calc_*` as canonical decimal strings.
 */
export function calcAudit(input = {}) {
  const maxRows = input.max_rows ?? TIERS.free.rowLimit;
  const rows = input.rows;
  if (!Array.isArray(rows)) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'rows must be an array of objects.' });
  }
  if (rows.length > maxRows) {
    throw new SheetPressError('E_ROW_LIMIT', {
      error: `Row count ${rows.length} exceeds limit ${maxRows}.`,
    });
  }

  const pack = input.pack_id ? getPack(input.pack_id) : null;
  if (input.pack_id && !pack) {
    throw new SheetPressError('E_PACK_UNKNOWN', { error: `Unknown pack_id: ${input.pack_id}` });
  }

  const baseRules = pack?.default_calc_rules || {};
  const userRules = input.rules || {};
  const rules = {
    ...baseRules,
    ...userRules,
    tax: userRules.tax || baseRules.tax || null,
  };

  const currency = String(rules.currency || 'USD').trim().toUpperCase();
  const dp = resolveCurrencyDp(rules);
  const roundingMode = rules.rounding_mode || 'half_away_from_zero';
  const taxScope = rules.tax?.scope || 'per_line';
  const taxMode = rules.tax?.mode || 'exclusive';
  const taxRate = rules.tax?.rate_pct !== undefined ? parseMicroDecimal(rules.tax.rate_pct, { numberLocale: rules.number_locale || 'auto' }) : 0n;
  const parseOpts = {
    numberLocale: rules.number_locale || 'auto',
    strict: Boolean(rules.strict),
    roundingMode,
  };

  const computedRows = rows.map((r) => ({ ...r }));
  const discrepancies = [];
  const lineFields = rules.line_fields || null;

  let sumGross = 0n;
  let sumDiscount = 0n;
  let sumSubtotal = 0n;
  let sumTax = 0n;
  let sumGrand = 0n;

  if (lineFields) {
    for (let i = 0; i < rows.length; i++) {
      const calc = computeLine(rows[i], lineFields, rules, dp, roundingMode, parseOpts);
      if (!calc) continue;
      sumGross += calc.gross;
      sumDiscount += calc.discount;
      sumSubtotal += calc.net;
      sumTax += calc.tax;
      sumGrand += calc.total;

      computedRows[i].__calc_gross = formatMicroDecimal(calc.gross, dp);
      computedRows[i].__calc_discount = formatMicroDecimal(calc.discount, dp);
      computedRows[i].__calc_subtotal = formatMicroDecimal(calc.net, dp);
      computedRows[i].__calc_tax = formatMicroDecimal(calc.tax, dp);
      computedRows[i].__calc_total = formatMicroDecimal(calc.total, dp);

      const repSub = getCellOrNull(rows[i], lineFields.reported_subtotal);
      if (repSub !== null) {
        const rep = roundScaled(parseMicroDecimal(repSub, parseOpts), dp, roundingMode);
        if (rep !== calc.net) {
          discrepancies.push({
            row_index: i,
            field: lineFields.reported_subtotal,
            reported: formatMicroDecimal(rep, dp),
            expected: formatMicroDecimal(calc.net, dp),
            delta: formatMicroDecimal(rep - calc.net, dp),
            severity: 'error',
          });
        }
      }

      const repTax = getCellOrNull(rows[i], lineFields.reported_tax);
      if (repTax !== null && taxScope === 'per_line') {
        const rep = roundScaled(parseMicroDecimal(repTax, parseOpts), dp, roundingMode);
        if (rep !== calc.tax) {
          discrepancies.push({
            row_index: i,
            field: lineFields.reported_tax,
            reported: formatMicroDecimal(rep, dp),
            expected: formatMicroDecimal(calc.tax, dp),
            delta: formatMicroDecimal(rep - calc.tax, dp),
            severity: 'error',
          });
        }
      }

      const repTot = getCellOrNull(rows[i], lineFields.reported_total);
      if (repTot !== null && taxScope === 'per_line') {
        const rep = roundScaled(parseMicroDecimal(repTot, parseOpts), dp, roundingMode);
        if (rep !== calc.total) {
          discrepancies.push({
            row_index: i,
            field: lineFields.reported_total,
            reported: formatMicroDecimal(rep, dp),
            expected: formatMicroDecimal(calc.total, dp),
            delta: formatMicroDecimal(rep - calc.total, dp),
            severity: 'error',
          });
        }
      }
    }

    if (taxRate > 0n && taxScope === 'on_subtotal') {
      const unitFactor = 10n ** BigInt(6 - dp);
      if (taxMode === 'inclusive') {
        const denom = (100n * MICRO_SCALE) + taxRate;
        const netTotal = divRoundBigInt(sumSubtotal * 100n * MICRO_SCALE, denom * unitFactor, roundingMode) * unitFactor;
        sumTax = sumSubtotal - netTotal;
        sumGrand = sumSubtotal;
        sumSubtotal = netTotal;
      } else {
        sumTax = divRoundBigInt(sumSubtotal * taxRate, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
        sumGrand = sumSubtotal + sumTax;
      }
    }
  }

  // Column aggregations
  const aggregations = {};
  const aggSpecs = Array.isArray(rules.aggregations) ? rules.aggregations : [];
  for (const spec of aggSpecs) {
    const field = spec.field;
    const ops = Array.isArray(spec.ops) ? spec.ops : ['sum', 'mean', 'min', 'max', 'count'];
    const values = [];
    const distinct = new Set();
    for (const row of rows) {
      const raw = getCellOrNull(row, field);
      if (raw === null) continue;
      const v = parseMicroDecimal(raw, parseOpts);
      values.push(v);
      distinct.add(v.toString());
    }
    const sorted = values.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const n = values.length;
    const sum = values.reduce((acc, v) => acc + v, 0n);
    const out = {};

    if (ops.includes('count')) out.count = n;
    if (ops.includes('distinct_count')) out.distinct_count = distinct.size;
    if (n > 0) {
      const mean = divRoundBigInt(sum, BigInt(n), roundingMode);
      if (ops.includes('sum')) out.sum = formatMicroDecimal(sum, dp, false, roundingMode);
      if (ops.includes('mean')) out.mean = formatMicroDecimal(mean, dp, false, roundingMode);
      if (ops.includes('median')) out.median = formatMicroDecimal(percentileLinearR7(sorted, 1, 2, roundingMode), dp, false, roundingMode);
      if (ops.includes('min')) out.min = formatMicroDecimal(sorted[0], dp, false, roundingMode);
      if (ops.includes('max')) out.max = formatMicroDecimal(sorted[n - 1], dp, false, roundingMode);
      if (ops.includes('stddev')) {
        const isPop = rules.stddev_mode === 'population';
        const denom = isPop ? BigInt(n) : BigInt(n - 1);
        if (denom > 0n) {
          // Exact variance in scale 10^12 -> compute in 10^16 for 4dp sqrt accuracy
          const extra = 10_000n; // 10^4 so sqrt adds 2 dp -> total 8dp -> format 4dp
          let sqSumNum = 0n;
          const exactMeanNum = sum; // divided by n
          for (const v of values) {
            const diffNum = v * BigInt(n) - exactMeanNum;
            sqSumNum += diffNum * diffNum;
          }
          // Variance * n^2 * denom -> scaled to (10^6 * 10^2)^2
          const varScaled = divRoundBigInt(sqSumNum * extra, BigInt(n) * BigInt(n) * denom, 'half_away_from_zero');
          // varScaled is variance * 10^16 -> sqrt is stddev * 10^8 -> divide by 10^4 for 4dp integer
          const sdE8 = bigIntSqrt(varScaled);
          const sdMicro = divRoundBigInt(sdE8, 100n, 'half_away_from_zero');
          out.stddev = formatMicroDecimal(sdMicro, 4);
        } else {
          out.stddev = '0.0000';
        }
      }
    }
    aggregations[field] = out;
  }

  // Ranking & grading
  const rankings = [];
  if (rules.ranking && rules.ranking.field) {
    const rField = rules.ranking.field;
    const desc = (rules.ranking.order || 'desc') === 'desc';
    const mode = rules.ranking.mode || 'competition';
    const entries = [];
    for (let i = 0; i < rows.length; i++) {
      const raw = getCellOrNull(rows[i], rField);
      if (raw === null) continue;
      entries.push({ row_index: i, value: parseMicroDecimal(raw, parseOpts) });
    }
    entries.sort((a, b) => {
      if (a.value === b.value) return a.row_index - b.row_index;
      const cmp = a.value < b.value ? -1 : 1;
      return desc ? -cmp : cmp;
    });
    const grades = Array.isArray(rules.ranking.grades)
      ? rules.ranking.grades.map((g) => ({ min: parseMicroDecimal(g.min, parseOpts), label: String(g.label) }))
          .sort((a, b) => (a.min < b.min ? 1 : a.min > b.min ? -1 : 0))
      : null;

    let lastRank = 0;
    let lastVal = null;
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      let rank;
      if (lastVal !== null && e.value === lastVal) {
        rank = lastRank;
      } else {
        rank = mode === 'dense' ? lastRank + 1 : idx + 1;
      }
      lastRank = rank;
      lastVal = e.value;
      computedRows[e.row_index].__calc_rank = rank;

      let gradeLabel = null;
      if (grades) {
        const hit = grades.find((g) => e.value >= g.min);
        gradeLabel = hit ? hit.label : null;
        if (gradeLabel !== null) computedRows[e.row_index].__calc_grade = gradeLabel;
      }
      rankings.push({
        row_index: e.row_index,
        value: formatMicroDecimal(e.value, dp),
        rank,
        ...(gradeLabel !== null ? { grade: gradeLabel } : {}),
      });
    }
  }

  // IQR anomalies (R-7 linear quartiles)
  const anomalies = [];
  if (rules.anomaly && Array.isArray(rules.anomaly.fields)) {
    const multMicro = parseMicroDecimal(rules.anomaly.iqr_multiplier ?? '1.5', parseOpts);
    for (const aField of rules.anomaly.fields) {
      const items = [];
      for (let i = 0; i < rows.length; i++) {
        const raw = getCellOrNull(rows[i], aField);
        if (raw === null) continue;
        items.push({ row_index: i, value: parseMicroDecimal(raw, parseOpts) });
      }
      if (items.length < 4) continue;
      const sorted = items.map((x) => x.value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const q1 = percentileLinearR7(sorted, 1, 4, roundingMode);
      const q3 = percentileLinearR7(sorted, 3, 4, roundingMode);
      const iqr = q3 - q1;
      const fence = divRoundBigInt(iqr * multMicro, MICRO_SCALE, 'half_away_from_zero');
      const low = q1 - fence;
      const high = q3 + fence;
      for (const item of items) {
        if (item.value < low || item.value > high) {
          anomalies.push({
            row_index: item.row_index,
            field: aField,
            value: formatMicroDecimal(item.value, dp),
            lower_fence: formatMicroDecimal(low, dp),
            upper_fence: formatMicroDecimal(high, dp),
            reason: item.value > high ? 'high_outlier' : 'low_outlier',
          });
        }
      }
    }
  }

  // Duplicate detection
  const duplicates = [];
  if (rules.duplicate_key_field) {
    const kField = rules.duplicate_key_field;
    const seen = new Map();
    for (let i = 0; i < rows.length; i++) {
      const key = String(rows[i][kField] ?? '').trim();
      if (!key) continue;
      if (seen.has(key)) {
        duplicates.push({ key, field: kField, first_row_index: seen.get(key), duplicate_row_index: i });
      } else {
        seen.set(key, i);
      }
    }
  }

  return {
    ok: true,
    currency,
    currency_dp: dp,
    rounding_mode: roundingMode,
    tax_scope: taxScope,
    computed_rows: computedRows,
    totals: {
      gross: formatMicroDecimal(sumGross, dp),
      discount: formatMicroDecimal(sumDiscount, dp),
      subtotal: formatMicroDecimal(sumSubtotal, dp),
      tax: formatMicroDecimal(sumTax, dp),
      grand_total: formatMicroDecimal(sumGrand, dp),
    },
    aggregations,
    rankings,
    discrepancies,
    anomalies,
    duplicates,
    summary: {
      row_count: rows.length,
      discrepancy_count: discrepancies.length,
      anomaly_count: anomalies.length,
      duplicate_count: duplicates.length,
    },
  };
}
