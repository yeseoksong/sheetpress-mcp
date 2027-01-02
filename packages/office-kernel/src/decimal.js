import { SheetPressError } from './errors.js';

export const MICRO_SCALE = 1_000_000n;
export const MICRO_DP = 6;

export const CURRENCY_DP = Object.freeze({
  KRW: 0,
  JPY: 0,
  VND: 0,
  CLP: 0,
  USD: 2,
  EUR: 2,
  GBP: 2,
  CNY: 2,
  CAD: 2,
  AUD: 2,
  SGD: 2,
  HKD: 2,
  CHF: 2,
  KWD: 3,
  BHD: 3,
  OMR: 3,
});

export const MAX_EXTRA_FRAC_DIGITS = 40;
const VALID_ROUNDING_MODES = new Set(['half_away_from_zero', 'half_even', 'floor', 'ceil']);

function assertRoundingMode(mode) {
  if (!VALID_ROUNDING_MODES.has(mode)) {
    throw new SheetPressError('E_INVALID_INPUT', { error: `Invalid rounding mode: ${String(mode)}` });
  }
  return mode;
}

function assertDp(dp) {
  if (typeof dp !== 'number' || !Number.isInteger(dp) || dp < 0 || dp > MICRO_DP) {
    throw new SheetPressError('E_INVALID_INPUT', { error: `Decimal precision dp must be an integer 0..${MICRO_DP}.` });
  }
  return dp;
}

function pow10(exp) {
  let out = 1n;
  for (let i = 0; i < exp; i++) out *= 10n;
  return out;
}

const LEADING_CURRENCY_CHARS = new Set(['$', '\u20AC', '\u00A3', '\u20A9', '\u00A5']);

function stripLeadingCurrencyAndTrim(rawStr) {
  const trimmed = String(rawStr).trim();
  let start = 0;
  while (start < trimmed.length && (LEADING_CURRENCY_CHARS.has(trimmed[start]) || /\s/.test(trimmed[start]))) {
    start += 1;
  }
  return start === 0 ? trimmed : trimmed.slice(start).trim();
}

/**
 * Normalizes a monetary/numeric string honoring explicit numberLocale.
 * Throws E_AMBIGUOUS_NUMBER when strict && numberLocale === 'auto' && "1.234"-style ambiguity occurs.
 */
function normalizeDecimalString(rawStr, numberLocale = 'auto', strict = false) {
  let s = stripLeadingCurrencyAndTrim(rawStr);
  if (!s) {
    throw new SheetPressError('E_UNSAFE_NUMBER', { error: 'Empty numeric value.' });
  }
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  if (/[eE]/.test(s)) {
    throw new SheetPressError('E_UNSAFE_NUMBER', { error: `Scientific notation rejected: ${rawStr}` });
  }

  if (strict && numberLocale === 'auto' && /^\d{1,3}([.,])\d{3}$/.test(s)) {
    throw new SheetPressError('E_AMBIGUOUS_NUMBER', { error: `Ambiguous decimal/thousands separator: ${rawStr}` });
  }

  if (numberLocale === 'eu') {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (numberLocale === 'en' || numberLocale === 'ko') {
    s = s.replace(/,/g, '');
  } else {
    // auto: if both ',' and '.', the rightmost separator is decimal
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma !== -1 && lastDot !== -1) {
      if (lastComma > lastDot) {
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        s = s.replace(/,/g, '');
      }
    } else if (lastComma !== -1) {
      if (/^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
      else s = s.replace(',', '.');
    }
  }

  if (!/^\d+(?:\.\d+)?$/.test(s)) {
    throw new SheetPressError('E_UNSAFE_NUMBER', { error: `Invalid decimal number: ${rawStr}` });
  }
  return negative ? `-${s}` : s;
}

/**
 * Exact BigInt division `num / den` (den > 0n) with symmetric rounding rules.
 */
export function divRoundBigInt(num, den, mode = 'half_away_from_zero') {
  assertRoundingMode(mode);
  if (den <= 0n) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'Division denominator must be positive.' });
  }
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = absNum / den;
  const r = absNum % den;
  if (r === 0n) return neg ? -q : q;

  if (mode === 'floor') {
    return neg ? -(q + 1n) : q;
  }
  if (mode === 'ceil') {
    return neg ? -q : q + 1n;
  }

  const twoR = r * 2n;
  let inc = false;
  if (mode === 'half_even') {
    if (twoR > den) inc = true;
    else if (twoR === den) inc = (q & 1n) === 1n;
  } else {
    // half_away_from_zero (default)
    inc = twoR >= den;
  }
  const absResult = inc ? q + 1n : q;
  return neg ? -absResult : absResult;
}

/**
 * Parses a decimal string or safe JSON number into an exact micro-unit BigInt (scale 10^6).
 */
export function parseMicroDecimal(raw, options = {}) {
  const mode = assertRoundingMode(options.roundingMode || 'half_away_from_zero');
  let cleanStr;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || Math.abs(raw) > Number.MAX_SAFE_INTEGER) {
      throw new SheetPressError('E_UNSAFE_NUMBER', { error: `Unsafe JS number: ${String(raw)}` });
    }
    const asStr = String(raw);
    if (/[eE]/.test(asStr)) {
      throw new SheetPressError('E_UNSAFE_NUMBER', { error: `Scientific JS number rejected: ${asStr}` });
    }
    cleanStr = asStr;
  } else if (typeof raw === 'string') {
    cleanStr = normalizeDecimalString(raw, options.numberLocale || 'auto', Boolean(options.strict));
  } else if (typeof raw === 'bigint') {
    return raw * MICRO_SCALE;
  } else {
    throw new SheetPressError('E_UNSAFE_NUMBER', { error: `Unsupported numeric type: ${typeof raw}` });
  }

  const neg = cleanStr.startsWith('-');
  const unsigned = neg ? cleanStr.slice(1) : cleanStr;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '000000').slice(0, MICRO_DP);
  const absScaled = BigInt(intPart) * MICRO_SCALE + BigInt(paddedFrac);
  let signedScaled = neg ? -absScaled : absScaled;

  if (fracPart.length > MICRO_DP) {
    const extraDigits = fracPart.slice(MICRO_DP);
    if (extraDigits.length > MAX_EXTRA_FRAC_DIGITS) {
      throw new SheetPressError('E_UNSAFE_NUMBER', {
        error: `Fractional precision exceeds ${MICRO_DP + MAX_EXTRA_FRAC_DIGITS} digits.`,
      });
    }
    const extraDen = pow10(extraDigits.length);
    const extraBig = BigInt(extraDigits);
    const signedNum = signedScaled * extraDen + (neg ? -extraBig : extraBig);
    signedScaled = divRoundBigInt(signedNum, extraDen, mode);
  }
  return signedScaled;
}

/**
 * Multiplies two micro-unit BigInts and rounds directly to `dp` decimal places,
 * preserving sub-micro tie precision (e.g. 0.001 * 0.0005 = 0.0000005).
 * Returns a micro-unit BigInt rounded to `dp`.
 */
export function mulRoundMicro(a, b, dp = 2, mode = 'half_away_from_zero') {
  const safeDp = assertDp(dp);
  assertRoundingMode(mode);
  const stepDown = pow10(MICRO_DP - safeDp);
  const roundedAtDp = divRoundBigInt(a * b, MICRO_SCALE * stepDown, mode);
  return roundedAtDp * stepDown;
}

/**
 * Rounds an existing micro-unit BigInt to `dp` decimal places (still returned in micro-units).
 */
export function roundScaled(value, dp = 2, mode = 'half_away_from_zero') {
  const safeDp = assertDp(dp);
  assertRoundingMode(mode);
  if (safeDp === MICRO_DP) return value;
  const factor = pow10(MICRO_DP - safeDp);
  return divRoundBigInt(value, factor, mode) * factor;
}

export function formatMicroDecimal(value, dp = 2, trimTrailingZeros = false, mode = 'half_away_from_zero') {
  const safeDp = assertDp(dp);
  assertRoundingMode(mode);
  const roundedSigned = roundScaled(value, safeDp, mode);
  const neg = roundedSigned < 0n;
  const rounded = neg ? -roundedSigned : roundedSigned;
  const intPart = rounded / MICRO_SCALE;
  if (safeDp === 0) {
    if (intPart === 0n) return '0';
    return `${neg ? '-' : ''}${intPart.toString()}`;
  }
  const fracRaw = (rounded % MICRO_SCALE).toString().padStart(MICRO_DP, '0').slice(0, safeDp);
  const frac = trimTrailingZeros ? fracRaw.replace(/0+$/, '') : fracRaw;
  const sign = (neg && (intPart !== 0n || /[1-9]/.test(frac))) ? '-' : '';
  return frac ? `${sign}${intPart.toString()}.${frac}` : `${sign}${intPart.toString()}`;
}

/**
 * Integer square root via Newton's method for non-negative BigInt, rounded to nearest integer.
 */
export function bigIntSqrt(n) {
  if (n < 0n) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'Cannot take square root of negative BigInt.' });
  }
  if (n === 0n) return 0n;
  if (n < 3n) return 1n;
  if (n === 3n) return 2n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  // Round to nearest integer
  if ((x + 1n) * (x + 1n) - n < n - x * x) return x + 1n;
  return x;
}

/**
 * Exact linear R-7 percentile (Excel PERCENTILE.INC) over sorted micro-unit BigInts.
 */
export function percentileLinearR7(sortedValues, pNum, pDen, mode = 'half_away_from_zero') {
  assertRoundingMode(mode);
  if (!Number.isInteger(pDen) || pDen <= 0 || !Number.isInteger(pNum) || pNum < 0 || pNum > pDen) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'Percentile fraction must satisfy 0 <= pNum <= pDen and pDen > 0.' });
  }
  const n = sortedValues.length;
  if (n === 0) return 0n;
  if (n === 1) return sortedValues[0];
  const den = BigInt(pDen);
  const scaledPos = BigInt(n - 1) * BigInt(pNum);
  const idx = Number(scaledPos / den);
  const rem = scaledPos % den;
  if (rem === 0n || idx >= n - 1) return sortedValues[idx];
  const low = sortedValues[idx];
  const high = sortedValues[idx + 1];
  return divRoundBigInt(low * (den - rem) + high * rem, den, mode);
}

/**
 * Penny-conserving proportional BigInt allocator (signed Hamilton / largest-remainder method).
 * Guarantees `sum(shares) === totalMicro` and every `share % 10^(6 - dp) === 0n` with zero float math,
 * preserving signed shares across mixed positive + credit-note weights and falling back to uniform
 * shares when signed weights cancel to zero.
 */
export function allocateProportionalMicro(totalMicro, weightsMicro, dp = 2) {
  const safeDp = assertDp(dp);
  if (typeof totalMicro !== 'bigint') {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'totalMicro must be a BigInt.' });
  }
  if (!Array.isArray(weightsMicro) || weightsMicro.length === 0) {
    throw new SheetPressError('E_INVALID_INPUT', { error: 'weightsMicro must be a non-empty array of BigInts.' });
  }
  for (let i = 0; i < weightsMicro.length; i++) {
    if (typeof weightsMicro[i] !== 'bigint') {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'weightsMicro elements must be BigInts.' });
    }
  }
  const quantum = pow10(MICRO_DP - safeDp);
  if (totalMicro % quantum !== 0n) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `totalMicro must align to currency quantum 10^${MICRO_DP - safeDp}.`,
    });
  }

  const m = weightsMicro.length;
  const totalQuanta = totalMicro / quantum;
  if (totalQuanta === 0n) {
    return new Array(m).fill(0n);
  }

  let weightSum = 0n;
  for (let i = 0; i < m; i++) weightSum += weightsMicro[i];
  const useUniform = weightSum === 0n;
  const effSum = useUniform ? BigInt(m) : weightSum;
  const signS = effSum < 0n ? -1n : 1n;
  const denom = effSum * signS; // strictly > 0n

  const baseQuanta = new Array(m);
  const candidates = new Array(m);
  let sumBase = 0n;
  for (let i = 0; i < m; i++) {
    const w = useUniform ? 1n : weightsMicro[i];
    const num = totalQuanta * w * signS;
    let q = num / denom;
    let r = num % denom;
    if (r < 0n) {
      q -= 1n;
      r += denom;
    }
    baseQuanta[i] = q;
    sumBase += q;
    candidates[i] = { idx: i, r, absW: w < 0n ? -w : w };
  }

  const remainderQuanta = Number(totalQuanta - sumBase);
  if (remainderQuanta > 0) {
    candidates.sort((a, b) => {
      if (b.r !== a.r) return b.r > a.r ? 1 : -1;
      if (b.absW !== a.absW) return b.absW > a.absW ? 1 : -1;
      return a.idx - b.idx;
    });
    for (let k = 0; k < remainderQuanta; k++) {
      baseQuanta[candidates[k].idx] += 1n;
    }
  }

  return baseQuanta.map((q) => q * quantum);
}
