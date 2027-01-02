import { SheetPressError, TIERS } from './errors.js';
import { getPack } from './packs/index.js';
import {
  CURRENCY_DP,
  MICRO_DP,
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

function buildRowNormIndex(row) {
  const bestByNorm = new Map();
  for (const k of Object.keys(row)) {
    const v = row[k];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    const norm = normHeaderKey(k);
    if (!norm) continue;
    const prev = bestByNorm.get(norm);
    // Deterministic UTF-16 code-unit tie-breaker so key insertion order never alters totals.
    if (!prev || k < prev.key) {
      bestByNorm.set(norm, { key: k, val: v });
    }
  }
  return bestByNorm;
}

function getCellOrNull(row, fieldName, orderedAliases = null, rowNormCache = null, isExplicit = false) {
  const hasAliases = Array.isArray(orderedAliases) && orderedAliases.length > 0;
  if (!fieldName && !hasAliases) return null;
  if (fieldName && (!hasAliases || isExplicit) && Object.prototype.hasOwnProperty.call(row, fieldName)) {
    const v = row[fieldName];
    if (v !== null && v !== undefined && String(v).trim() !== '') return v;
    if (!hasAliases) return null;
  }
  if (hasAliases) {
    let bestByNorm;
    if (rowNormCache) {
      if (!rowNormCache.map) rowNormCache.map = buildRowNormIndex(row);
      bestByNorm = rowNormCache.map;
    } else {
      bestByNorm = buildRowNormIndex(row);
    }
    for (const alias of orderedAliases) {
      const hit = bestByNorm.get(alias);
      if (hit) return hit.val;
    }
  }
  return null;
}

function computeLine(row, lineFields, rules, dp, roundingMode, parseOpts, inferredAliasMap = null, rowNormCache = null, explicitFields = null) {
  const qtyRaw = getCellOrNull(row, lineFields.qty, inferredAliasMap?.qty || null, rowNormCache, Boolean(explicitFields?.has('qty')));
  const priceRaw = getCellOrNull(row, lineFields.unit_price, inferredAliasMap?.unit_price || null, rowNormCache, Boolean(explicitFields?.has('unit_price')));
  if (qtyRaw === null && priceRaw === null) {
    return null;
  }
  const qty = qtyRaw === null ? MICRO_SCALE : parseMicroDecimal(qtyRaw, parseOpts);
  const unitPrice = priceRaw === null ? 0n : parseMicroDecimal(priceRaw, parseOpts);
  const unitFactor = 10n ** BigInt(6 - dp);
  const gross = mulRoundMicro(qty, unitPrice, dp, roundingMode);
  const grossMicro = mulRoundMicro(qty, unitPrice, MICRO_DP, roundingMode);

  if (!rules.allow_negative_lines && gross < 0n) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'Negative line total disallowed unless allow_negative_lines is true.',
    });
  }

  const pctRaw = getCellOrNull(row, lineFields.discount_pct, inferredAliasMap?.discount_pct || null, rowNormCache, Boolean(explicitFields?.has('discount_pct')));
  const fixRaw = getCellOrNull(row, lineFields.discount_fixed, inferredAliasMap?.discount_fixed || null, rowNormCache, Boolean(explicitFields?.has('discount_fixed')));
  const discPct = pctRaw === null ? 0n : parseMicroDecimal(pctRaw, parseOpts);
  const discFixedMicro = fixRaw === null ? 0n : parseMicroDecimal(fixRaw, parseOpts);
  const discFixed = fixRaw === null ? 0n : roundScaled(discFixedMicro, dp, roundingMode);

  let afterDiscount = gross;
  let totalDiscount = 0n;
  let afterDiscountMicro = grossMicro;
  let totalDiscountMicro = 0n;
  if ((rules.discount_order || 'pct_then_fixed') === 'fixed_then_pct') {
    const afterFix = gross - discFixed;
    const pctAmt = divRoundBigInt(afterFix * discPct, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
    afterDiscount = afterFix - pctAmt;
    totalDiscount = discFixed + pctAmt;

    const afterFixMicro = grossMicro - discFixedMicro;
    const pctAmtMicro = divRoundBigInt(afterFixMicro * discPct, 100n * MICRO_SCALE, roundingMode);
    afterDiscountMicro = afterFixMicro - pctAmtMicro;
    totalDiscountMicro = discFixedMicro + pctAmtMicro;
  } else {
    const pctAmt = divRoundBigInt(gross * discPct, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
    afterDiscount = gross - pctAmt - discFixed;
    totalDiscount = pctAmt + discFixed;

    const pctAmtMicro = divRoundBigInt(grossMicro * discPct, 100n * MICRO_SCALE, roundingMode);
    afterDiscountMicro = grossMicro - pctAmtMicro - discFixedMicro;
    totalDiscountMicro = pctAmtMicro + discFixedMicro;
  }

  const taxCfg = rules.tax || null;
  const taxRate = taxCfg && taxCfg.rate_pct !== undefined ? parseMicroDecimal(taxCfg.rate_pct, parseOpts) : 0n;
  const taxMode = taxCfg?.mode || 'exclusive';
  const taxScope = taxCfg?.scope || 'per_line';

  let net = afterDiscount;
  let tax = 0n;
  let total = afterDiscount;
  let netMicro = afterDiscountMicro;
  let taxMicro = 0n;
  let totalMicro = afterDiscountMicro;

  if (taxRate > 0n && taxScope === 'per_line') {
    if (taxMode === 'inclusive') {
      const denom = (100n * MICRO_SCALE) + taxRate;
      net = divRoundBigInt(afterDiscount * 100n * MICRO_SCALE, denom * unitFactor, roundingMode) * unitFactor;
      tax = afterDiscount - net;
      total = afterDiscount;

      netMicro = divRoundBigInt(afterDiscountMicro * 100n * MICRO_SCALE, denom, roundingMode);
      taxMicro = afterDiscountMicro - netMicro;
      totalMicro = afterDiscountMicro;
    } else {
      tax = divRoundBigInt(afterDiscount * taxRate, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
      total = afterDiscount + tax;

      taxMicro = divRoundBigInt(afterDiscountMicro * taxRate, 100n * MICRO_SCALE, roundingMode);
      totalMicro = afterDiscountMicro + taxMicro;
    }
  }

  if (!rules.allow_negative_lines && (afterDiscount < 0n || total < 0n)) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'Negative line total disallowed unless allow_negative_lines is true.',
    });
  }

  return {
    gross,
    discount: totalDiscount,
    afterDiscount,
    net,
    tax,
    total,
    grossMicro,
    discountMicro: totalDiscountMicro,
    afterDiscountMicro,
    netMicro,
    taxMicro,
    totalMicro,
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normHeaderKey(key) {
  return String(key).normalize('NFC').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

const LINE_FIELD_ALIASES = Object.freeze({
  qty: Object.freeze(['qty', 'quantity', 'units', '수량', '개수']),
  unit_price: Object.freeze(['unit price', 'unitprice', 'price', 'unit cost', '단가', '판매단가', '공급단가']),
  unit_price_rate_fallback: Object.freeze(['rate']),
  discount_pct: Object.freeze(['discount pct', 'discount rate', 'discount %', 'discount%', 'disc pct', 'disc rate', '할인율']),
  discount_fixed: Object.freeze(['discount fixed', 'discount amount', 'disc amount', '할인액', '할인금액']),
  reported_subtotal_explicit: Object.freeze(['reported subtotal', 'reported_subtotal']),
  reported_subtotal_reconcile: Object.freeze(['subtotal', 'sub total', 'net amount', '공급가액', '소계']),
  reported_tax_explicit: Object.freeze(['reported tax', 'reported_tax']),
  reported_tax_reconcile: Object.freeze(['tax amount', 'vat', 'tax', '부가세', '세액']),
  reported_total_explicit: Object.freeze(['reported total', 'reported_total']),
  reported_total_reconcile: Object.freeze(['total amount', 'grand total', 'line total', 'total', '합계', '총액']),
});

/**
 * Resolves line-math column bindings in strict precedence order:
 * 1) Explicit `rules.line_fields` (exact keys, unchanged legacy behavior)
 * 2) Object alias `rules.line_math` (exact keys)
 * 3) Opt-out `rules.line_math === false` -> null
 * 4) Auto-inference when `line_math: true`, `userRules.tax`/`discount`/`discount_order`/`reconcile`,
 *    or explicit `mapping` (`qty`/`unit_price`) is supplied:
 *    - Preserves exact original keys from `mapping` (no trim mutation); in inferred mode, falls back
 *      to ordered alias lookup when a selected column is unset, missing, or empty on a row (including late qty)
 *    - Multiple keys normalizing identically break ties by ascending UTF-16 code-unit order (insertion-order invariant)
 *    - Ambiguous `rate` only binds as `unit_price` when a `qty` column is present and no standard price alias matched
 *    - Generic `discount` binds to `discount_pct`/`discount_fixed` only when `discount.mode` specifies it
 *    - Generic `subtotal`/`tax`/`total` reconcile columns only bind when `rules.reconcile === true`
 */
function resolveLineFields(rows, rules, userRules, mapping) {
  if (isPlainObject(rules.line_fields)) return { lineFields: rules.line_fields, aliasMap: null, explicitFields: null, warning: null };
  if (isPlainObject(rules.line_math)) return { lineFields: rules.line_math, aliasMap: null, explicitFields: null, warning: null };
  if (rules.line_math === false) return { lineFields: null, aliasMap: null, explicitFields: null, warning: null };

  const mapObj = isPlainObject(mapping) ? mapping : null;
  const hasExplicitLineMapping = Boolean(
    mapObj &&
      ((Object.hasOwn(mapObj, 'qty') && typeof mapObj.qty === 'string' && mapObj.qty.trim()) ||
        (Object.hasOwn(mapObj, 'unit_price') && typeof mapObj.unit_price === 'string' && mapObj.unit_price.trim()))
  );
  const shouldInfer =
    rules.line_math === true ||
    Boolean(userRules.tax) ||
    Boolean(userRules.discount) ||
    Boolean(userRules.discount_order) ||
    userRules.reconcile === true ||
    hasExplicitLineMapping;
  if (!shouldInfer) return { lineFields: null, aliasMap: null, explicitFields: null, warning: null };

  const normToActual = new Map();
  const scanRange = (start, end) => {
    for (let i = start; i < end; i++) {
      const row = rows[i];
      if (!isPlainObject(row)) continue;
      for (const key of Object.keys(row)) {
        const norm = normHeaderKey(key);
        if (norm) {
          const prev = normToActual.get(norm);
          // Deterministic UTF-16 code-unit tie-breaker so header insertion order never alters totals.
          if (!prev || key < prev) normToActual.set(norm, key);
        }
      }
    }
  };
  const fastLimit = Math.min(rows.length, 20);
  scanRange(0, fastLimit);

  const pickMapped = (canonical) => {
    if (!mapObj || !Object.hasOwn(mapObj, canonical)) return null;
    const val = mapObj[canonical];
    return typeof val === 'string' && val.trim().length > 0 ? val : null;
  };
  const pickAlias = (aliases) => {
    for (const alias of aliases) {
      const found = normToActual.get(normHeaderKey(alias));
      if (found) return found;
    }
    return null;
  };
  const makeOrderedAliases = (selected, mapped, aliases) => {
    const out = [];
    const seen = new Set();
    const add = (val) => {
      if (!val) return;
      const n = normHeaderKey(val);
      if (n && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    };
    add(selected);
    add(mapped);
    for (const a of aliases) add(a);
    return out;
  };

  let mappedQty = pickMapped('qty');
  let mappedUnitPrice = pickMapped('unit_price');
  let qty = mappedQty || pickAlias(LINE_FIELD_ALIASES.qty);
  let directUnitPrice = mappedUnitPrice || pickAlias(LINE_FIELD_ALIASES.unit_price);
  let usedRateFallback = false;
  let unitPrice = directUnitPrice;
  if (!unitPrice && qty) {
    const rateCol = pickAlias(LINE_FIELD_ALIASES.unit_price_rate_fallback);
    if (rateCol) {
      unitPrice = rateCol;
      usedRateFallback = true;
    }
  }

  // Sparse-table fallback: only scan past row 20 when unit_price was not found in the first 20 rows.
  if (!unitPrice && rows.length > fastLimit) {
    scanRange(fastLimit, rows.length);
    qty = mappedQty || pickAlias(LINE_FIELD_ALIASES.qty);
    directUnitPrice = mappedUnitPrice || pickAlias(LINE_FIELD_ALIASES.unit_price);
    unitPrice = directUnitPrice;
    if (!unitPrice && qty) {
      const rateCol = pickAlias(LINE_FIELD_ALIASES.unit_price_rate_fallback);
      if (rateCol) {
        unitPrice = rateCol;
        usedRateFallback = true;
      }
    }
  }

  if (!unitPrice) {
    const warning =
      rules.line_math === true
        ? 'line_math was requested, but no recognizable unit_price column was found in rows.'
        : null;
    return { lineFields: null, aliasMap: null, explicitFields: null, warning };
  }

  const inferred = { unit_price: unitPrice };
  const explicitFields = new Set();
  if (mappedUnitPrice) explicitFields.add('unit_price');
  if (mappedQty) explicitFields.add('qty');
  // Only allow `rate` as a per-row fallback when `rate` was actually selected as unit_price.
  const unitPriceAliases = usedRateFallback
    ? [...LINE_FIELD_ALIASES.unit_price, ...LINE_FIELD_ALIASES.unit_price_rate_fallback]
    : LINE_FIELD_ALIASES.unit_price;
  const aliasMap = {
    unit_price: makeOrderedAliases(unitPrice, mappedUnitPrice, unitPriceAliases),
    // Always allow per-row qty alias lookup in inferred mode so qty columns appearing past row 20 are honored.
    qty: makeOrderedAliases(qty && qty !== unitPrice ? qty : null, mappedQty, LINE_FIELD_ALIASES.qty),
  };

  if (qty && qty !== unitPrice) {
    inferred.qty = qty;
  }

  const discountMode = isPlainObject(userRules.discount) ? String(userRules.discount.mode || '').trim().toLowerCase() : '';
  const discPctAliases = discountMode === 'percent'
    ? [...LINE_FIELD_ALIASES.discount_pct, 'discount']
    : LINE_FIELD_ALIASES.discount_pct;
  const discFixAliases = discountMode === 'fixed'
    ? [...LINE_FIELD_ALIASES.discount_fixed, 'discount']
    : LINE_FIELD_ALIASES.discount_fixed;

  const mappedDiscPct = pickMapped('discount_pct');
  const discountPct = mappedDiscPct || pickAlias(discPctAliases);
  if (discountPct && discountPct !== unitPrice && discountPct !== qty) {
    inferred.discount_pct = discountPct;
    if (mappedDiscPct) explicitFields.add('discount_pct');
    aliasMap.discount_pct = makeOrderedAliases(discountPct, mappedDiscPct, discPctAliases);
  }
  const mappedDiscFix = pickMapped('discount_fixed');
  const discountFixed = mappedDiscFix || pickAlias(discFixAliases);
  if (discountFixed && discountFixed !== unitPrice && discountFixed !== qty && discountFixed !== inferred.discount_pct) {
    inferred.discount_fixed = discountFixed;
    if (mappedDiscFix) explicitFields.add('discount_fixed');
    aliasMap.discount_fixed = makeOrderedAliases(discountFixed, mappedDiscFix, discFixAliases);
  }

  if (rules.reconcile !== false) {
    const reconcileAll = rules.reconcile === true;
    for (const [slot, expAliases, recAliases] of [
      ['reported_subtotal', LINE_FIELD_ALIASES.reported_subtotal_explicit, LINE_FIELD_ALIASES.reported_subtotal_reconcile],
      ['reported_tax', LINE_FIELD_ALIASES.reported_tax_explicit, LINE_FIELD_ALIASES.reported_tax_reconcile],
      ['reported_total', LINE_FIELD_ALIASES.reported_total_explicit, LINE_FIELD_ALIASES.reported_total_reconcile],
    ]) {
      const mapped = pickMapped(slot);
      const found = mapped || pickAlias(expAliases) || (reconcileAll ? pickAlias(recAliases) : null);
      if (found) {
        inferred[slot] = found;
        if (mapped) explicitFields.add(slot);
        aliasMap[slot] = makeOrderedAliases(found, mapped, reconcileAll ? [...expAliases, ...recAliases] : expAliases);
      }
    }
  }

  return { lineFields: inferred, aliasMap, explicitFields, warning: null };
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

  // Strip stale __calc_* metadata once from source rows so re-audits never read or emit old values.
  const cleanRows = rows.map((r) => {
    const clean = {};
    if (r && typeof r === 'object') {
      for (const [k, v] of Object.entries(r)) {
        if (!k.startsWith('__calc_')) clean[k] = v;
      }
    }
    return clean;
  });
  const computedRows = cleanRows.map((r) => ({ ...r }));
  const discrepancies = [];
  const warnings = [];
  const { lineFields, aliasMap: inferredAliasMap, explicitFields, warning: lineWarning } = resolveLineFields(
    cleanRows,
    rules,
    userRules,
    input.mapping
  );
  if (lineWarning) warnings.push(lineWarning);

  let sumGross = 0n;
  let sumDiscount = 0n;
  let sumSubtotal = 0n;
  let sumTax = 0n;
  let sumGrand = 0n;
  let sumGrossMicro = 0n;
  let sumDiscountMicro = 0n;
  let sumSubtotalMicro = 0n;
  let sumTaxMicro = 0n;
  let sumGrandMicro = 0n;

  if (lineFields) {
    for (let i = 0; i < cleanRows.length; i++) {
      const rowNormCache = inferredAliasMap ? { map: null } : null;
      const calc = computeLine(cleanRows[i], lineFields, rules, dp, roundingMode, parseOpts, inferredAliasMap, rowNormCache, explicitFields);
      if (!calc) continue;
      sumGross += calc.gross;
      sumDiscount += calc.discount;
      sumSubtotal += calc.net;
      sumTax += calc.tax;
      sumGrand += calc.total;
      sumGrossMicro += calc.grossMicro;
      sumDiscountMicro += calc.discountMicro;
      sumSubtotalMicro += calc.netMicro;
      sumTaxMicro += calc.taxMicro;
      sumGrandMicro += calc.totalMicro;

      computedRows[i].__calc_gross = formatMicroDecimal(calc.gross, dp);
      computedRows[i].__calc_discount = formatMicroDecimal(calc.discount, dp);
      computedRows[i].__calc_subtotal = formatMicroDecimal(calc.net, dp);
      computedRows[i].__calc_tax = formatMicroDecimal(calc.tax, dp);
      computedRows[i].__calc_total = formatMicroDecimal(calc.total, dp);
      // In `per_line` scope, sum(row residual) == rounding_residual_micro.grand_total.
      // In `on_subtotal` scope, line tax is deferred, so sum(row residual) == rounding_residual_micro.subtotal.
      const rowResidualMicro = calc.total - calc.totalMicro;
      computedRows[i].__calc_rounding_residual = formatMicroDecimal(rowResidualMicro, MICRO_DP);
      computedRows[i].__calc_rounding_residual_micro = rowResidualMicro.toString();

      const repSub = getCellOrNull(cleanRows[i], lineFields.reported_subtotal, inferredAliasMap?.reported_subtotal || null, rowNormCache, Boolean(explicitFields?.has('reported_subtotal')));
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

      const repTax = getCellOrNull(cleanRows[i], lineFields.reported_tax, inferredAliasMap?.reported_tax || null, rowNormCache, Boolean(explicitFields?.has('reported_tax')));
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

      const repTot = getCellOrNull(cleanRows[i], lineFields.reported_total, inferredAliasMap?.reported_total || null, rowNormCache, Boolean(explicitFields?.has('reported_total')));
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

        const netTotalMicro = divRoundBigInt(sumSubtotalMicro * 100n * MICRO_SCALE, denom, roundingMode);
        sumTaxMicro = sumSubtotalMicro - netTotalMicro;
        sumGrandMicro = sumSubtotalMicro;
        sumSubtotalMicro = netTotalMicro;
      } else {
        sumTax = divRoundBigInt(sumSubtotal * taxRate, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
        sumGrand = sumSubtotal + sumTax;

        sumTaxMicro = divRoundBigInt(sumSubtotalMicro * taxRate, 100n * MICRO_SCALE, roundingMode);
        sumGrandMicro = sumSubtotalMicro + sumTaxMicro;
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
    for (const row of computedRows) {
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
    for (let i = 0; i < computedRows.length; i++) {
      const raw = getCellOrNull(computedRows[i], rField);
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
      for (let i = 0; i < computedRows.length; i++) {
        const raw = getCellOrNull(computedRows[i], aField);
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
    for (let i = 0; i < computedRows.length; i++) {
      const key = String(computedRows[i][kField] ?? '').trim();
      if (!key) continue;
      if (seen.has(key)) {
        duplicates.push({ key, field: kField, first_row_index: seen.get(key), duplicate_row_index: i });
      } else {
        seen.set(key, i);
      }
    }
  }

  const residualGrossMicro = sumGross - sumGrossMicro;
  const residualDiscountMicro = sumDiscount - sumDiscountMicro;
  const residualSubtotalMicro = sumSubtotal - sumSubtotalMicro;
  const residualTaxMicro = sumTax - sumTaxMicro;
  const residualGrandMicro = sumGrand - sumGrandMicro;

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
    rounding_residual: {
      scale_dp: MICRO_DP,
      gross: formatMicroDecimal(residualGrossMicro, MICRO_DP),
      discount: formatMicroDecimal(residualDiscountMicro, MICRO_DP),
      subtotal: formatMicroDecimal(residualSubtotalMicro, MICRO_DP),
      tax: formatMicroDecimal(residualTaxMicro, MICRO_DP),
      grand_total: formatMicroDecimal(residualGrandMicro, MICRO_DP),
    },
    rounding_residual_micro: {
      scale_dp: MICRO_DP,
      gross: residualGrossMicro.toString(),
      discount: residualDiscountMicro.toString(),
      subtotal: residualSubtotalMicro.toString(),
      tax: residualTaxMicro.toString(),
      grand_total: residualGrandMicro.toString(),
    },
    aggregations,
    rankings,
    discrepancies,
    anomalies,
    duplicates,
    ...(warnings.length > 0 ? { warnings } : {}),
    summary: {
      row_count: rows.length,
      discrepancy_count: discrepancies.length,
      anomaly_count: anomalies.length,
      duplicate_count: duplicates.length,
    },
  };
}
