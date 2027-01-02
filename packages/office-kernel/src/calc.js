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
  allocateProportionalMicro,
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

const EXPECTED_TOTAL_KEYS = Object.freeze(['gross', 'discount', 'subtotal', 'tax', 'grand_total']);
const REGIME_ROUNDING_MODES = Object.freeze(['half_away_from_zero', 'half_even', 'floor', 'ceil']);
const REGIME_DISCOUNT_ORDERS = Object.freeze(['pct_then_fixed', 'fixed_then_pct']);
const MAX_GROUP_BY_COLUMNS = 4;
const MAX_WHERE_CLAUSES = 16;
const MAX_WHERE_SET_ITEMS = 100;
const MAX_SELECT_FIELDS = 64;
const MAX_ROLLUP_LINE_ITEMS = 100;
const ALLOWED_WHERE_KEYS = new Set(['field', 'op', 'value', 'case_sensitive']);
const NUMERIC_WHERE_OPS = new Set(['gt', 'gte', 'lt', 'lte', 'num_eq', 'num_neq', 'between']);
const STRING_WHERE_OPS = new Set(['eq', 'neq', 'in', 'not_in', 'contains', 'starts_with', 'is_empty', 'not_empty']);
const FILTER_ROWS_MODES = new Set(['all', 'discrepancies', 'anomalies', 'duplicates', 'exceptions']);

function assertScalarFilterValue(v, label) {
  if (v === null || v === undefined || typeof v === 'object') {
    throw new SheetPressError('E_INVALID_INPUT', { error: `${label} must be a scalar string, number, or boolean.` });
  }
}

function assertNumericScalarValue(v, label) {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'object' || String(v).trim() === '') {
    throw new SheetPressError('E_INVALID_INPUT', { error: `${label} must be a non-empty numeric value.` });
  }
}

function compileWhereClauses(rawWhere, parseOpts) {
  if (!Array.isArray(rawWhere) || rawWhere.length === 0 || rawWhere.length > MAX_WHERE_CLAUSES) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `rules.where must be a non-empty array of 1..${MAX_WHERE_CLAUSES} predicate clauses.`,
    });
  }
  return rawWhere.map((clause, idx) => {
    if (!isPlainObject(clause)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `rules.where[${idx}] must be a plain object.` });
    }
    for (const k of Object.keys(clause)) {
      if (!ALLOWED_WHERE_KEYS.has(k)) {
        throw new SheetPressError('E_INVALID_INPUT', { error: `Unknown rules.where[${idx}] key: "${k}".` });
      }
    }
    if (typeof clause.field !== 'string' || !clause.field.trim()) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `rules.where[${idx}].field must be a non-empty string.` });
    }
    const fieldNorm = normHeaderKey(clause.field);
    if (!fieldNorm) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `rules.where[${idx}].field is invalid.` });
    }
    const op = typeof clause.op === 'string' ? clause.op.trim() : '';
    if (!NUMERIC_WHERE_OPS.has(op) && !STRING_WHERE_OPS.has(op)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Unsupported rules.where[${idx}].op: "${clause.op}".` });
    }
    if (clause.case_sensitive !== undefined && typeof clause.case_sensitive !== 'boolean') {
      throw new SheetPressError('E_INVALID_INPUT', { error: `rules.where[${idx}].case_sensitive must be a boolean.` });
    }
    const colSpec = { label: clause.field, norm: fieldNorm };

    if (op === 'is_empty' || op === 'not_empty') {
      if (clause.value !== undefined) {
        throw new SheetPressError('E_INVALID_INPUT', {
          error: `rules.where[${idx}].value must be omitted for "${op}".`,
        });
      }
      return { colSpec, op };
    }

    if (NUMERIC_WHERE_OPS.has(op)) {
      if (op === 'between') {
        if (!Array.isArray(clause.value) || clause.value.length !== 2) {
          throw new SheetPressError('E_INVALID_INPUT', {
            error: `rules.where[${idx}].value for "between" must be a [min, max] pair.`,
          });
        }
        assertNumericScalarValue(clause.value[0], `rules.where[${idx}].value[0]`);
        assertNumericScalarValue(clause.value[1], `rules.where[${idx}].value[1]`);
        const minMicro = parseMicroDecimal(clause.value[0], parseOpts);
        const maxMicro = parseMicroDecimal(clause.value[1], parseOpts);
        if (minMicro > maxMicro) {
          throw new SheetPressError('E_INVALID_INPUT', {
            error: `rules.where[${idx}] "between" min must be <= max.`,
          });
        }
        return { colSpec, op, isNumeric: true, minMicro, maxMicro };
      }
      assertNumericScalarValue(clause.value, `rules.where[${idx}].value`);
      const targetMicro = parseMicroDecimal(clause.value, parseOpts);
      return { colSpec, op, isNumeric: true, targetMicro };
    }

    const defaultCaseSensitive = !(op === 'contains' || op === 'starts_with');
    const caseSensitive = clause.case_sensitive ?? defaultCaseSensitive;
    const normStr = (v, trimVal) => {
      const base = trimVal ? String(v).normalize('NFC').trim() : String(v).normalize('NFC');
      return caseSensitive ? base : base.toLowerCase();
    };

    if (op === 'in' || op === 'not_in') {
      if (!Array.isArray(clause.value) || clause.value.length === 0 || clause.value.length > MAX_WHERE_SET_ITEMS) {
        throw new SheetPressError('E_INVALID_INPUT', {
          error: `rules.where[${idx}].value for "${op}" must be an array of 1..${MAX_WHERE_SET_ITEMS} scalars.`,
        });
      }
      const set = new Set();
      for (const item of clause.value) {
        assertScalarFilterValue(item, `rules.where[${idx}].value item`);
        set.add(normStr(item, true));
      }
      return { colSpec, op, caseSensitive, valueSet: set };
    }

    assertScalarFilterValue(clause.value, `rules.where[${idx}].value`);
    if (op === 'contains' || op === 'starts_with') {
      const needle = normStr(clause.value, false);
      if (needle.length === 0) {
        throw new SheetPressError('E_INVALID_INPUT', {
          error: `rules.where[${idx}].value for "${op}" must not be empty.`,
        });
      }
      return { colSpec, op, caseSensitive, needle };
    }
    return { colSpec, op, caseSensitive, targetText: normStr(clause.value, true) };
  });
}

function resolveRawCellForSpec(row, colSpec, rowNormCache) {
  if (Object.prototype.hasOwnProperty.call(row, colSpec.label)) {
    const direct = row[colSpec.label];
    if (direct !== null && direct !== undefined && String(direct).trim() !== '') {
      return direct;
    }
  }
  if (!rowNormCache.map) rowNormCache.map = buildRowNormIndex(row);
  const hit = rowNormCache.map.get(colSpec.norm);
  if (hit && hit.val !== null && hit.val !== undefined) {
    return hit.val;
  }
  return null;
}

function matchesWhereClauses(row, compiledClauses, rowNormCache, parseOpts) {
  for (const c of compiledClauses) {
    const raw = resolveRawCellForSpec(row, c.colSpec, rowNormCache);
    const strTrim = raw === null ? '' : String(raw).normalize('NFC').trim();
    if (c.op === 'is_empty') {
      if (strTrim !== '') return false;
      continue;
    }
    if (c.op === 'not_empty') {
      if (strTrim === '') return false;
      continue;
    }
    if (c.isNumeric) {
      if (strTrim === '') return false;
      let valMicro;
      try {
        valMicro = parseMicroDecimal(raw, parseOpts);
      } catch (err) {
        if (parseOpts.strict) throw err;
        return false;
      }
      if (c.op === 'gt' && !(valMicro > c.targetMicro)) return false;
      if (c.op === 'gte' && !(valMicro >= c.targetMicro)) return false;
      if (c.op === 'lt' && !(valMicro < c.targetMicro)) return false;
      if (c.op === 'lte' && !(valMicro <= c.targetMicro)) return false;
      if (c.op === 'num_eq' && !(valMicro === c.targetMicro)) return false;
      if (c.op === 'num_neq' && !(valMicro !== c.targetMicro)) return false;
      if (c.op === 'between' && !(valMicro >= c.minMicro && valMicro <= c.maxMicro)) return false;
      continue;
    }
    const cmpTrim = c.caseSensitive ? strTrim : strTrim.toLowerCase();
    if (c.op === 'eq' && cmpTrim !== c.targetText) return false;
    if (c.op === 'neq' && cmpTrim === c.targetText) return false;
    if (c.op === 'in' && !c.valueSet.has(cmpTrim)) return false;
    if (c.op === 'not_in' && c.valueSet.has(cmpTrim)) return false;
    if (c.op === 'contains' || c.op === 'starts_with') {
      const fullNorm = raw === null ? '' : String(raw).normalize('NFC');
      const hay = c.caseSensitive ? fullNorm : fullNorm.toLowerCase();
      if (c.op === 'contains' && !hay.includes(c.needle)) return false;
      if (c.op === 'starts_with' && !hay.startsWith(c.needle)) return false;
    }
  }
  return true;
}

function normalizeSelectFields(rawSelect) {
  if (!Array.isArray(rawSelect) || rawSelect.length === 0 || rawSelect.length > MAX_SELECT_FIELDS) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `rules.select_fields must be a non-empty array of 1..${MAX_SELECT_FIELDS} column names.`,
    });
  }
  const seen = new Set();
  const specs = [];
  for (const col of rawSelect) {
    if (typeof col !== 'string' || !col.trim()) {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'rules.select_fields items must be non-empty strings.' });
    }
    const norm = normHeaderKey(col);
    if (!norm || seen.has(norm)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Duplicate or invalid select_fields column: "${col}".` });
    }
    seen.add(norm);
    specs.push({ label: col, norm });
  }
  return specs;
}

function applyFieldProjection(rowsToProject, selectSpecs, includeCalcColumns) {
  if (!selectSpecs && includeCalcColumns) return rowsToProject;
  return rowsToProject.map((row) => {
    if (!selectSpecs) {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        if (!k.startsWith('__calc_')) out[k] = v;
      }
      return out;
    }
    const cache = { map: null };
    const out = {};
    for (const spec of selectSpecs) {
      if (Object.prototype.hasOwnProperty.call(row, spec.label)) {
        out[spec.label] = row[spec.label] ?? '';
      } else {
        const hit = resolveRawCellForSpec(row, spec, cache);
        out[spec.label] = hit === null ? '' : hit;
      }
    }
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith('__sp_')) {
        out[k] = v;
      } else if (includeCalcColumns && k.startsWith('__calc_')) {
        out[k] = v;
      }
    }
    return out;
  });
}

function buildRolledUpMasterRows({
  rollupSpecs,
  rollupGroups,
  cleanRows,
  computedRows,
  rowNormCaches,
  lineCalcs,
  lineFields,
  currency,
  dp,
  hasLineAllocation,
}) {
  const keyNormSet = new Set(rollupSpecs.map((s) => s.norm));
  const lineMathNormSet = new Set();
  if (lineFields) {
    for (const col of Object.values(lineFields)) {
      if (typeof col === 'string' && col.trim()) {
        lineMathNormSet.add(normHeaderKey(col));
      }
    }
  }
  for (const alias of [
    ...LINE_FIELD_ALIASES.qty,
    ...LINE_FIELD_ALIASES.unit_price,
    ...LINE_FIELD_ALIASES.discount_pct,
    ...LINE_FIELD_ALIASES.discount_fixed,
  ]) {
    lineMathNormSet.add(normHeaderKey(alias));
  }

  const bucketsByMapKey = new Map();
  for (let i = 0; i < cleanRows.length; i++) {
    const tuple = rollupSpecs.map((spec) => resolveGroupCellString(cleanRows[i], spec, rowNormCaches[i]));
    const mapKey = JSON.stringify(tuple);
    let list = bucketsByMapKey.get(mapKey);
    if (!list) {
      list = [];
      bucketsByMapKey.set(mapKey, list);
    }
    list.push(i);
  }

  return rollupGroups.map((group) => {
    const tuple = rollupSpecs.map((spec) => group.key[spec.label] ?? '');
    const indices = bucketsByMapKey.get(JSON.stringify(tuple)) || [];
    const master = {};
    for (let c = 0; c < rollupSpecs.length; c++) {
      master[rollupSpecs[c].label] = tuple[c];
    }

    // Collect candidate descriptive columns in deterministic first-seen order
    const candidateCols = [];
    const seenCols = new Set();
    for (const idx of indices) {
      const r = cleanRows[idx];
      for (const k of Object.keys(r)) {
        if (k.startsWith('__sp_') || k.startsWith('__calc_')) continue;
        const kn = normHeaderKey(k);
        if (!kn || keyNormSet.has(kn) || seenCols.has(k)) continue;
        if (indices.length > 1 && lineMathNormSet.has(kn)) continue;
        seenCols.add(k);
        candidateCols.push(k);
      }
    }

    for (const col of candidateCols) {
      if (indices.length === 1) {
        master[col] = cleanRows[indices[0]][col];
        continue;
      }
      let uniformVal = null;
      let conflict = false;
      for (const idx of indices) {
        const raw = cleanRows[idx][col];
        const trimmed = raw === null || raw === undefined ? '' : String(raw).normalize('NFC').trim();
        if (!trimmed) continue;
        if (uniformVal === null) {
          uniformVal = trimmed;
        } else if (uniformVal !== trimmed) {
          conflict = true;
          break;
        }
      }
      if (!conflict && uniformVal !== null) {
        master[col] = uniformVal;
      }
    }

    master.__calc_line_count = group.row_count;
    master.__calc_gross = group.totals.gross;
    master.__calc_discount = group.totals.discount;
    master.__calc_subtotal = group.totals.subtotal;
    master.__calc_tax = group.totals.tax;
    master.__calc_total = group.totals.grand_total;
    master.__calc_rounding_residual = formatMicroDecimal(BigInt(group.rounding_residual_micro.grand_total), MICRO_DP);
    master.__calc_rounding_residual_micro = group.rounding_residual_micro.grand_total;
    if (hasLineAllocation && group.allocated_totals) {
      master.__calc_allocated_subtotal = group.allocated_totals.subtotal;
      master.__calc_allocated_tax = group.allocated_totals.tax;
      master.__calc_allocated_total = group.allocated_totals.grand_total;
    }

    const lineItems = [];
    const cap = Math.min(indices.length, MAX_ROLLUP_LINE_ITEMS);
    for (let p = 0; p < cap; p++) {
      const idx = indices[p];
      const src = cleanRows[idx];
      const calcRow = computedRows[idx];
      const item = {};
      for (const [k, v] of Object.entries(src)) {
        if (!k.startsWith('__sp_') && !k.startsWith('__calc_')) item[k] = v;
      }
      if (lineCalcs[idx]) {
        item.__calc_subtotal = calcRow.__calc_subtotal;
        item.__calc_tax = calcRow.__calc_tax;
        item.__calc_total = calcRow.__calc_allocated_total ?? calcRow.__calc_total;
      }
      lineItems.push(item);
    }

    master.__sp_line_items = lineItems;
    master.__sp_rollup_meta = {
      group_keys: rollupSpecs.map((s) => s.label),
      line_count: group.row_count,
      truncated_lines: Math.max(0, indices.length - cap),
      currency,
      dp,
      totals: group.totals,
      allocated_totals: group.allocated_totals || null,
    };
    return master;
  });
}

function applySubtotalTaxTotals(sumSubtotal, sumSubtotalMicro, taxRate, taxMode, dp, roundingMode) {
  let sub = sumSubtotal;
  let tax = 0n;
  let grand = sumSubtotal;
  let subMicro = sumSubtotalMicro;
  let taxMicro = 0n;
  let grandMicro = sumSubtotalMicro;
  if (taxRate <= 0n) {
    return { sub, tax, grand, subMicro, taxMicro, grandMicro };
  }
  const unitFactor = 10n ** BigInt(6 - dp);
  if (taxMode === 'inclusive') {
    const denom = (100n * MICRO_SCALE) + taxRate;
    const netTotal = divRoundBigInt(sub * 100n * MICRO_SCALE, denom * unitFactor, roundingMode) * unitFactor;
    tax = sub - netTotal;
    grand = sub;
    sub = netTotal;

    const netTotalMicro = divRoundBigInt(subMicro * 100n * MICRO_SCALE, denom, roundingMode);
    taxMicro = subMicro - netTotalMicro;
    grandMicro = subMicro;
    subMicro = netTotalMicro;
  } else {
    tax = divRoundBigInt(sub * taxRate, 100n * MICRO_SCALE * unitFactor, roundingMode) * unitFactor;
    grand = sub + tax;

    taxMicro = divRoundBigInt(subMicro * taxRate, 100n * MICRO_SCALE, roundingMode);
    grandMicro = subMicro + taxMicro;
  }
  return { sub, tax, grand, subMicro, taxMicro, grandMicro };
}

function computeCandidateRegimeTotals({
  cleanRows,
  rowNormCaches,
  lineFields,
  inferredAliasMap,
  explicitFields,
  baseRules,
  dp,
  taxRate,
  roundingMode,
  taxScope,
  taxMode,
  discountOrder,
}) {
  const candidateRules = {
    ...baseRules,
    rounding_mode: roundingMode,
    discount_order: discountOrder,
    tax: taxRate > 0n ? { rate_pct: baseRules.tax?.rate_pct ?? 0, mode: taxMode, scope: taxScope } : null,
  };
  const candidateParseOpts = {
    numberLocale: baseRules.number_locale || 'auto',
    strict: Boolean(baseRules.strict),
    roundingMode,
  };
  let gross = 0n;
  let discount = 0n;
  let subtotal = 0n;
  let tax = 0n;
  let grand = 0n;
  let subtotalMicro = 0n;
  for (let i = 0; i < cleanRows.length; i++) {
    const c = computeLine(
      cleanRows[i],
      lineFields,
      candidateRules,
      dp,
      roundingMode,
      candidateParseOpts,
      inferredAliasMap,
      rowNormCaches[i],
      explicitFields
    );
    if (!c) continue;
    gross += c.gross;
    discount += c.discount;
    subtotal += c.net;
    tax += c.tax;
    grand += c.total;
    subtotalMicro += c.netMicro;
  }
  if (taxRate > 0n && taxScope === 'on_subtotal') {
    const adj = applySubtotalTaxTotals(subtotal, subtotalMicro, taxRate, taxMode, dp, roundingMode);
    subtotal = adj.sub;
    tax = adj.tax;
    grand = adj.grand;
  }
  return { gross, discount, subtotal, tax, grand_total: grand };
}

function evaluateExpectedTotals({
  rawExpected,
  actualTotalsMicro,
  dp,
  parseOpts,
  lineFields,
  cleanRows,
  rowNormCaches,
  inferredAliasMap,
  explicitFields,
  rules,
  taxRate,
  taxScope,
  taxMode,
}) {
  if (!isPlainObject(rawExpected)) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'rules.expected_totals must be a plain object.' });
  }
  const suppliedKeys = Object.keys(rawExpected);
  if (suppliedKeys.length === 0) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'rules.expected_totals must specify at least one of gross, discount, subtotal, tax, or grand_total.',
    });
  }
  for (const k of suppliedKeys) {
    if (!EXPECTED_TOTAL_KEYS.includes(k)) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `Unknown expected_totals field "${k}". Allowed: ${EXPECTED_TOTAL_KEYS.join(', ')}.`,
      });
    }
    const v = rawExpected[k];
    if (v === null || v === undefined || String(v).trim() === '') {
      throw new SheetPressError('E_INVALID_INPUT', { error: `expected_totals.${k} must be a non-empty numeric value.` });
    }
  }

  const unitFactor = 10n ** BigInt(6 - dp);
  const expectedByKey = {};
  const fields = {};
  let allMatch = true;
  for (const k of EXPECTED_TOTAL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(rawExpected, k)) continue;
    const targetMicro = parseMicroDecimal(rawExpected[k], parseOpts);
    expectedByKey[k] = targetMicro;
    const computedMicro = actualTotalsMicro[k];
    const deltaMicro = computedMicro - targetMicro;
    const fieldDp = targetMicro % unitFactor === 0n ? dp : MICRO_DP;
    const fieldMatches = deltaMicro === 0n;
    if (!fieldMatches) allMatch = false;
    fields[k] = {
      target: formatMicroDecimal(targetMicro, fieldDp),
      computed: formatMicroDecimal(computedMicro, dp),
      delta: formatMicroDecimal(deltaMicro, fieldDp),
      delta_micro: deltaMicro.toString(),
      matches: fieldMatches,
    };
  }

  if (allMatch) {
    return {
      matches: true,
      diagnosis: 'exact_match',
      fields,
      matched_regimes: [],
    };
  }

  const matchedRegimes = [];
  if (lineFields) {
    const scopes = taxRate > 0n ? ['per_line', 'on_subtotal'] : [taxScope];
    const modes = taxRate > 0n ? [taxMode, taxMode === 'exclusive' ? 'inclusive' : 'exclusive'] : [taxMode];
    for (const rm of REGIME_ROUNDING_MODES) {
      for (const ts of scopes) {
        for (const tm of modes) {
          for (const dOrder of REGIME_DISCOUNT_ORDERS) {
            try {
              const cand = computeCandidateRegimeTotals({
                cleanRows,
                rowNormCaches,
                lineFields,
                inferredAliasMap,
                explicitFields,
                baseRules: rules,
                dp,
                taxRate,
                roundingMode: rm,
                taxScope: ts,
                taxMode: tm,
                discountOrder: dOrder,
              });
              let ok = true;
              for (const k of Object.keys(expectedByKey)) {
                if (cand[k] !== expectedByKey[k]) {
                  ok = false;
                  break;
                }
              }
              if (ok) {
                matchedRegimes.push({
                  rounding_mode: rm,
                  tax_scope: ts,
                  tax_mode: tm,
                  discount_order: dOrder,
                });
              }
            } catch (err) {
              if (!(err instanceof SheetPressError)) throw err;
            }
          }
        }
      }
    }
  }

  return {
    matches: false,
    diagnosis: matchedRegimes.length > 0 ? 'regime_difference' : 'arithmetic_or_data_error',
    fields,
    matched_regimes: matchedRegimes,
  };
}

function normalizeGroupByColumns(rawGroupBy) {
  let cols;
  if (typeof rawGroupBy === 'string') {
    cols = [rawGroupBy];
  } else if (Array.isArray(rawGroupBy)) {
    cols = rawGroupBy;
  } else {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'rules.group_by must be a column name string or array of 1..4 column names.',
    });
  }
  if (cols.length === 0 || cols.length > MAX_GROUP_BY_COLUMNS) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `rules.group_by must specify 1..${MAX_GROUP_BY_COLUMNS} column names.`,
    });
  }
  const seenNorm = new Set();
  const normalized = [];
  for (const col of cols) {
    if (typeof col !== 'string' || !col.trim()) {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'rules.group_by column names must be non-empty strings.' });
    }
    const norm = normHeaderKey(col);
    if (!norm || seenNorm.has(norm)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Duplicate or invalid group_by column: "${col}".` });
    }
    seenNorm.add(norm);
    normalized.push({ label: col, norm });
  }
  return normalized;
}

function resolveGroupCellString(row, colSpec, rowNormCache) {
  if (Object.prototype.hasOwnProperty.call(row, colSpec.label)) {
    const direct = row[colSpec.label];
    if (direct !== null && direct !== undefined && String(direct).trim() !== '') {
      return String(direct).normalize('NFC').trim();
    }
  }
  if (!rowNormCache.map) rowNormCache.map = buildRowNormIndex(row);
  const hit = rowNormCache.map.get(colSpec.norm);
  if (hit && hit.val !== null && hit.val !== undefined) {
    return String(hit.val).normalize('NFC').trim();
  }
  return '';
}

function buildGroupSubLedgers({
  groupSpecs,
  cleanRows,
  rowNormCaches,
  lineCalcs,
  lineFields,
  taxRate,
  taxScope,
  taxMode,
  dp,
  roundingMode,
  hasLineAllocation,
}) {
  const buckets = new Map();
  for (let i = 0; i < cleanRows.length; i++) {
    const tuple = groupSpecs.map((spec) => resolveGroupCellString(cleanRows[i], spec, rowNormCaches[i]));
    const mapKey = JSON.stringify(tuple);
    let bucket = buckets.get(mapKey);
    if (!bucket) {
      const keyObj = {};
      for (let c = 0; c < groupSpecs.length; c++) {
        keyObj[groupSpecs[c].label] = tuple[c];
      }
      bucket = {
        tuple,
        key: keyObj,
        row_count: 0,
        gross: 0n,
        discount: 0n,
        subtotal: 0n,
        tax: 0n,
        grand: 0n,
        grossMicro: 0n,
        discountMicro: 0n,
        subtotalMicro: 0n,
        taxMicro: 0n,
        grandMicro: 0n,
        allocSubtotal: 0n,
        allocTax: 0n,
        allocGrand: 0n,
      };
      buckets.set(mapKey, bucket);
    }
    bucket.row_count += 1;
    const calc = lineCalcs[i];
    if (!calc) continue;
    bucket.gross += calc.gross;
    bucket.discount += calc.discount;
    bucket.subtotal += calc.net;
    bucket.tax += calc.tax;
    bucket.grand += calc.total;
    bucket.grossMicro += calc.grossMicro;
    bucket.discountMicro += calc.discountMicro;
    bucket.subtotalMicro += calc.netMicro;
    bucket.taxMicro += calc.taxMicro;
    bucket.grandMicro += calc.totalMicro;
    if (hasLineAllocation) {
      bucket.allocSubtotal += calc.allocNet ?? 0n;
      bucket.allocTax += calc.allocTax ?? 0n;
      bucket.allocGrand += calc.allocTotal ?? 0n;
    }
  }

  const ordered = Array.from(buckets.values()).sort((a, b) => {
    for (let c = 0; c < a.tuple.length; c++) {
      if (a.tuple[c] !== b.tuple[c]) return a.tuple[c] < b.tuple[c] ? -1 : 1;
    }
    return 0;
  });

  return ordered.map((b) => {
    let sub = b.subtotal;
    let tax = b.tax;
    let grand = b.grand;
    let subMicro = b.subtotalMicro;
    let taxMicro = b.taxMicro;
    let grandMicro = b.grandMicro;
    if (lineFields && taxRate > 0n && taxScope === 'on_subtotal') {
      const adj = applySubtotalTaxTotals(sub, subMicro, taxRate, taxMode, dp, roundingMode);
      sub = adj.sub;
      tax = adj.tax;
      grand = adj.grand;
      subMicro = adj.subMicro;
      taxMicro = adj.taxMicro;
      grandMicro = adj.grandMicro;
    }
    return {
      key: b.key,
      row_count: b.row_count,
      totals: {
        gross: formatMicroDecimal(b.gross, dp),
        discount: formatMicroDecimal(b.discount, dp),
        subtotal: formatMicroDecimal(sub, dp),
        tax: formatMicroDecimal(tax, dp),
        grand_total: formatMicroDecimal(grand, dp),
      },
      ...(hasLineAllocation
        ? {
            allocated_totals: {
              subtotal: formatMicroDecimal(b.allocSubtotal, dp),
              tax: formatMicroDecimal(b.allocTax, dp),
              grand_total: formatMicroDecimal(b.allocGrand, dp),
            },
          }
        : {}),
      rounding_residual_micro: {
        scale_dp: MICRO_DP,
        gross: (b.gross - b.grossMicro).toString(),
        discount: (b.discount - b.discountMicro).toString(),
        subtotal: (sub - subMicro).toString(),
        tax: (tax - taxMicro).toString(),
        grand_total: (grand - grandMicro).toString(),
      },
    };
  });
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
  if (rules.tax?.allocate_to_lines !== undefined && typeof rules.tax.allocate_to_lines !== 'boolean') {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'rules.tax.allocate_to_lines must be a boolean.' });
  }
  const allocateTaxToLines = Boolean(rules.tax?.allocate_to_lines) && taxScope === 'on_subtotal';
  const groupSpecs = rules.group_by !== undefined && rules.group_by !== null ? normalizeGroupByColumns(rules.group_by) : null;
  const rollupSpecs = rules.rollup_by !== undefined && rules.rollup_by !== null ? normalizeGroupByColumns(rules.rollup_by) : null;
  const filterRowsMode = rules.filter_rows !== undefined && rules.filter_rows !== null ? String(rules.filter_rows) : 'all';
  if (!FILTER_ROWS_MODES.has(filterRowsMode)) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `rules.filter_rows must be one of: ${Array.from(FILTER_ROWS_MODES).join(', ')}.`,
    });
  }
  if (rollupSpecs && filterRowsMode !== 'all') {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'rules.rollup_by and rules.filter_rows cannot be combined in the same call.',
    });
  }
  const selectSpecs = rules.select_fields !== undefined && rules.select_fields !== null
    ? normalizeSelectFields(rules.select_fields)
    : null;
  if (rules.include_calc_columns !== undefined && typeof rules.include_calc_columns !== 'boolean') {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'rules.include_calc_columns must be a boolean.' });
  }
  const includeCalcColumns = rules.include_calc_columns !== false;
  const hasExpectedTotals = rules.expected_totals !== undefined && rules.expected_totals !== null;
  const parseOpts = {
    numberLocale: rules.number_locale || 'auto',
    strict: Boolean(rules.strict),
    roundingMode,
  };
  const whereClauses = rules.where !== undefined && rules.where !== null
    ? compileWhereClauses(rules.where, parseOpts)
    : null;
  const hasWhere = Boolean(whereClauses);

  // Strip stale __calc_* and internal rollup __sp_line_items/__sp_rollup_meta once from source rows so re-audits never read old values.
  const sourceCleanRows = rows.map((r) => {
    const clean = {};
    if (r && typeof r === 'object') {
      for (const [k, v] of Object.entries(r)) {
        if (!k.startsWith('__calc_') && k !== '__sp_line_items' && k !== '__sp_rollup_meta') {
          clean[k] = v;
        }
      }
    }
    return clean;
  });

  let cleanRows = sourceCleanRows;
  let rowNormCaches = sourceCleanRows.map(() => ({ map: null }));
  let cohortSourceIndices = sourceCleanRows.map((_, idx) => idx);
  if (whereClauses) {
    const nextRows = [];
    const nextCaches = [];
    const nextIndices = [];
    for (let sIdx = 0; sIdx < sourceCleanRows.length; sIdx++) {
      if (matchesWhereClauses(sourceCleanRows[sIdx], whereClauses, rowNormCaches[sIdx], parseOpts)) {
        nextRows.push(sourceCleanRows[sIdx]);
        nextCaches.push(rowNormCaches[sIdx]);
        nextIndices.push(sIdx);
      }
    }
    cleanRows = nextRows;
    rowNormCaches = nextCaches;
    cohortSourceIndices = nextIndices;
  }

  const computedRows = cleanRows.map((r, idx) => {
    const copy = { ...r };
    if (hasWhere || filterRowsMode !== 'all') {
      copy.__calc_source_row_index = cohortSourceIndices[idx];
    }
    return copy;
  });
  const lineCalcs = new Array(cleanRows.length).fill(null);
  const activeLineIndices = [];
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
      const rowNormCache = inferredAliasMap ? rowNormCaches[i] : null;
      const calc = computeLine(cleanRows[i], lineFields, rules, dp, roundingMode, parseOpts, inferredAliasMap, rowNormCache, explicitFields);
      if (!calc) continue;
      lineCalcs[i] = calc;
      activeLineIndices.push(i);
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
      const adj = applySubtotalTaxTotals(sumSubtotal, sumSubtotalMicro, taxRate, taxMode, dp, roundingMode);
      sumSubtotal = adj.sub;
      sumTax = adj.tax;
      sumGrand = adj.grand;
      sumSubtotalMicro = adj.subMicro;
      sumTaxMicro = adj.taxMicro;
      sumGrandMicro = adj.grandMicro;
    }

    if (allocateTaxToLines && activeLineIndices.length > 0) {
      const weights = activeLineIndices.map((idx) => lineCalcs[idx].afterDiscount);
      if (taxMode === 'inclusive') {
        const allocNets = allocateProportionalMicro(sumSubtotal, weights, dp);
        for (let k = 0; k < activeLineIndices.length; k++) {
          const idx = activeLineIndices[k];
          const c = lineCalcs[idx];
          const aNet = allocNets[k];
          const aTax = c.afterDiscount - aNet;
          const aTot = c.afterDiscount;
          c.allocNet = aNet;
          c.allocTax = aTax;
          c.allocTotal = aTot;
          computedRows[idx].__calc_allocated_subtotal = formatMicroDecimal(aNet, dp);
          computedRows[idx].__calc_allocated_tax = formatMicroDecimal(aTax, dp);
          computedRows[idx].__calc_allocated_total = formatMicroDecimal(aTot, dp);
        }
      } else {
        const allocTaxes = allocateProportionalMicro(sumTax, weights, dp);
        for (let k = 0; k < activeLineIndices.length; k++) {
          const idx = activeLineIndices[k];
          const c = lineCalcs[idx];
          const aNet = c.net;
          const aTax = allocTaxes[k];
          const aTot = aNet + aTax;
          c.allocNet = aNet;
          c.allocTax = aTax;
          c.allocTotal = aTot;
          computedRows[idx].__calc_allocated_tax = formatMicroDecimal(aTax, dp);
          computedRows[idx].__calc_allocated_total = formatMicroDecimal(aTot, dp);
        }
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

  const reconcileTotals = hasExpectedTotals
    ? evaluateExpectedTotals({
        rawExpected: rules.expected_totals,
        actualTotalsMicro: {
          gross: sumGross,
          discount: sumDiscount,
          subtotal: sumSubtotal,
          tax: sumTax,
          grand_total: sumGrand,
        },
        dp,
        parseOpts,
        lineFields,
        cleanRows,
        rowNormCaches,
        inferredAliasMap,
        explicitFields,
        rules,
        taxRate,
        taxScope,
        taxMode,
      })
    : null;

  const hasLineAllocation = Boolean(lineFields && allocateTaxToLines && activeLineIndices.length > 0);
  if (hasWhere) {
    for (const d of discrepancies) d.source_row_index = cohortSourceIndices[d.row_index];
    for (const a of anomalies) a.source_row_index = cohortSourceIndices[a.row_index];
    for (const r of rankings) r.source_row_index = cohortSourceIndices[r.row_index];
    for (const dup of duplicates) {
      dup.first_source_row_index = cohortSourceIndices[dup.first_row_index];
      dup.duplicate_source_row_index = cohortSourceIndices[dup.duplicate_row_index];
    }
  }

  const rollupGroups = rollupSpecs
    ? buildGroupSubLedgers({
        groupSpecs: rollupSpecs,
        cleanRows,
        rowNormCaches,
        lineCalcs,
        lineFields,
        taxRate,
        taxScope,
        taxMode,
        dp,
        roundingMode,
        hasLineAllocation,
      })
    : null;

  const groups = groupSpecs
    ? buildGroupSubLedgers({
        groupSpecs,
        cleanRows,
        rowNormCaches,
        lineCalcs,
        lineFields,
        taxRate,
        taxScope,
        taxMode,
        dp,
        roundingMode,
        hasLineAllocation,
      })
    : rollupGroups;

  let emittedRows = computedRows;
  if (rollupSpecs && rollupGroups) {
    emittedRows = buildRolledUpMasterRows({
      rollupSpecs,
      rollupGroups,
      cleanRows,
      computedRows,
      rowNormCaches,
      lineCalcs,
      lineFields,
      currency,
      dp,
      hasLineAllocation,
    });
  } else if (filterRowsMode !== 'all') {
    const flagged = new Set();
    if (filterRowsMode === 'discrepancies' || filterRowsMode === 'exceptions') {
      for (const d of discrepancies) flagged.add(d.row_index);
    }
    if (filterRowsMode === 'anomalies' || filterRowsMode === 'exceptions') {
      for (const a of anomalies) flagged.add(a.row_index);
    }
    if (filterRowsMode === 'duplicates' || filterRowsMode === 'exceptions') {
      for (const dup of duplicates) {
        flagged.add(dup.first_row_index);
        flagged.add(dup.duplicate_row_index);
      }
    }
    emittedRows = computedRows.filter((_, idx) => flagged.has(idx));
  }
  emittedRows = applyFieldProjection(emittedRows, selectSpecs, includeCalcColumns);

  const hasRowTransform = Boolean(hasWhere || filterRowsMode !== 'all' || rollupSpecs);

  return {
    ok: true,
    currency,
    currency_dp: dp,
    rounding_mode: roundingMode,
    tax_scope: taxScope,
    computed_rows: emittedRows,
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
    ...(reconcileTotals ? { reconcile_totals: reconcileTotals } : {}),
    ...(groups ? { groups } : {}),
    aggregations,
    rankings,
    discrepancies,
    anomalies,
    duplicates,
    ...(warnings.length > 0 ? { warnings } : {}),
    summary: {
      ...(hasWhere || filterRowsMode !== 'all' ? { source_row_count: rows.length } : {}),
      row_count: cleanRows.length,
      ...(hasRowTransform ? { emitted_row_count: emittedRows.length } : {}),
      discrepancy_count: discrepancies.length,
      anomaly_count: anomalies.length,
      duplicate_count: duplicates.length,
      ...(groups ? { group_count: groups.length } : {}),
    },
  };
}
