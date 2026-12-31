import { SheetPressError } from './errors.js';

export const THEMES = Object.freeze(['classic', 'modern', 'futuristic', 'minimal']);
export const DENSITIES = Object.freeze(['airy', 'balanced', 'compact']);
export const TYPO_SCALES = Object.freeze({ refined: 0.94, standard: 1.0, bold: 1.08 });
export const CATEGORIES = Object.freeze(['finance', 'education', 'events', 'operations', 'executive']);

export const MAX_PROFILE_BYTES = 256 * 1024;
export const MAX_LOGO_DECODED_BYTES = 153600;
export const MAX_FOOTER_CHARS = 160;
export const MAX_SIGNATURE_CHARS = 80;
export const MAX_SEAL_CHARS = 16;

const FORBIDDEN_PROFILE_KEYS = new Set([
  'rows',
  'row',
  'data',
  'email',
  'emails',
  'customer',
  'customers',
  'customer_name',
  'customer_names',
  'recipient',
  'recipients',
  'documents',
  'document_history',
  'history',
]);

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const DATA_LOGO_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/i;

export function estimateBase64Bytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
}

export function validateLogoDataUri(uri) {
  const s = String(uri || '').trim();
  if (!s) return { ok: true, value: '' };
  const match = s.match(DATA_LOGO_RE);
  if (!match) {
    return { ok: false, error: 'logo_data_uri must be image/png, image/jpeg, or image/webp base64 data URI.' };
  }
  const bytes = estimateBase64Bytes(match[2]);
  if (bytes > MAX_LOGO_DECODED_BYTES) {
    return { ok: false, error: `logo_data_uri decoded size (${bytes} bytes) exceeds ${MAX_LOGO_DECODED_BYTES} byte cap.` };
  }
  return { ok: true, value: s };
}

export function defaultStyleProfile() {
  const emptyScores = () => ({ classic: 0, modern: 0, futuristic: 0, minimal: 0 });
  return {
    version: 1,
    default_theme: 'modern',
    category_scores: {
      finance: emptyScores(),
      education: emptyScores(),
      events: emptyScores(),
      operations: emptyScores(),
      executive: emptyScores(),
    },
    density: 'balanced',
    typography_scale: 'standard',
    palette: {},
    brand_identity: {},
    table_style: {
      booktabs: true,
      zebra_tint: 'subtle',
      align_numbers: 'right',
    },
    per_pack_overrides: {},
    history_count: 0,
  };
}

function scanForbiddenKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PROFILE_KEYS.has(key.toLowerCase())) return key;
    const child = obj[key];
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      const hit = scanForbiddenKeys(child);
      if (hit) return hit;
    }
  }
  return null;
}

export function validateStyleProfile(rawProfile, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_PROFILE_BYTES;
  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    return { ok: false, error: 'Style profile must be a JSON object.' };
  }
  const byteSize = new TextEncoder().encode(JSON.stringify(rawProfile)).byteLength;
  if (byteSize > maxBytes) {
    return { ok: false, error: `Style profile (${byteSize} bytes) exceeds ${maxBytes} byte cap.` };
  }
  const badKey = scanForbiddenKeys(rawProfile);
  if (badKey) {
    return { ok: false, error: `Forbidden PII/data key in style profile: ${badKey}` };
  }

  const base = defaultStyleProfile();
  const profile = {
    ...base,
    version: 1,
    default_theme: THEMES.includes(rawProfile.default_theme) ? rawProfile.default_theme : 'modern',
    density: DENSITIES.includes(rawProfile.density) ? rawProfile.density : 'balanced',
    typography_scale: Object.prototype.hasOwnProperty.call(TYPO_SCALES, rawProfile.typography_scale)
      ? rawProfile.typography_scale
      : 'standard',
    palette: {},
    brand_identity: {},
    table_style: {
      booktabs: true,
      zebra_tint: rawProfile.table_style?.zebra_tint === 'none' ? 'none' : 'subtle',
      align_numbers: 'right',
    },
    per_pack_overrides: {},
    history_count: Number.isInteger(rawProfile.history_count) && rawProfile.history_count >= 0
      ? rawProfile.history_count
      : 0,
  };

  if (rawProfile.category_scores && typeof rawProfile.category_scores === 'object') {
    for (const cat of CATEGORIES) {
      const src = rawProfile.category_scores[cat];
      if (!src || typeof src !== 'object') continue;
      for (const t of THEMES) {
        const val = Number(src[t]);
        if (Number.isFinite(val) && val >= 0 && val <= 1000) {
          profile.category_scores[cat][t] = val;
        }
      }
    }
  }

  if (rawProfile.palette && typeof rawProfile.palette === 'object') {
    if (rawProfile.palette.primary_hex && HEX_RE.test(String(rawProfile.palette.primary_hex))) {
      profile.palette.primary_hex = String(rawProfile.palette.primary_hex).toUpperCase();
    }
    if (rawProfile.palette.accent_hex && HEX_RE.test(String(rawProfile.palette.accent_hex))) {
      profile.palette.accent_hex = String(rawProfile.palette.accent_hex).toUpperCase();
    }
  }

  if (rawProfile.brand_identity && typeof rawProfile.brand_identity === 'object') {
    const b = rawProfile.brand_identity;
    if (typeof b.organization === 'string' && b.organization.trim()) {
      profile.brand_identity.organization = b.organization.trim().slice(0, 80);
    }
    if (typeof b.footer_text === 'string') {
      profile.brand_identity.footer_text = b.footer_text.trim().slice(0, MAX_FOOTER_CHARS);
    }
    if (typeof b.signature_text === 'string') {
      profile.brand_identity.signature_text = b.signature_text.trim().slice(0, MAX_SIGNATURE_CHARS);
    }
    if (typeof b.seal_stamp_text === 'string') {
      profile.brand_identity.seal_stamp_text = b.seal_stamp_text.trim().slice(0, MAX_SEAL_CHARS);
    }
    if (typeof b.logo_data_uri === 'string' && b.logo_data_uri.trim()) {
      if (options.allowLogo === false) {
        return { ok: false, error: 'logo_data_uri not permitted under current profile byte cap.' };
      }
      const logoCheck = validateLogoDataUri(b.logo_data_uri);
      if (!logoCheck.ok) return { ok: false, error: logoCheck.error };
      profile.brand_identity.logo_data_uri = logoCheck.value;
    }
  }

  if (rawProfile.per_pack_overrides && typeof rawProfile.per_pack_overrides === 'object') {
    for (const [pid, ov] of Object.entries(rawProfile.per_pack_overrides)) {
      if (!/^[a-z][a-z0-9_]{1,40}$/.test(pid) || !ov || typeof ov !== 'object') continue;
      const clean = {};
      if (THEMES.includes(ov.theme)) clean.theme = ov.theme;
      if (DENSITIES.includes(ov.density)) clean.density = ov.density;
      if (HEX_RE.test(String(ov.primary_hex || ''))) clean.primary_hex = String(ov.primary_hex).toUpperCase();
      profile.per_pack_overrides[pid] = clean;
    }
  }

  return { ok: true, profile };
}

export function getThemeTokens(theme) {
  if (theme === 'classic') {
    return {
      name: 'classic',
      label: 'CLASSIC / HERITAGE',
      fontHeading: "NanumMyeongjo, 'AppleMyungjo', Georgia, Garamond, serif",
      fontBody: "NanumMyeongjo, 'AppleMyungjo', Georgia, serif",
      fontMeta: "Georgia, 'Times New Roman', serif",
      ink: '#1C1917',
      muted: '#57534E',
      surface: '#FBF8F1',
      paper: '#FFFFFF',
      primary: '#7C2D12',
      accent: '#92400E',
      rule: '#D6CFC0',
      subtleRow: '#F7F3EA',
    };
  }
  if (theme === 'futuristic') {
    return {
      name: 'futuristic',
      label: 'FUTURISTIC / TELEMETRY',
      fontHeading: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', Inter, sans-serif",
      fontBody: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', Arial, sans-serif",
      fontMeta: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      ink: '#141824',
      muted: '#4B5565',
      surface: '#F7F8FA',
      paper: '#FFFFFF',
      primary: '#1E192D',
      accent: '#6D56A4',
      rule: '#CFD6E0',
      subtleRow: '#F4F6F9',
    };
  }
  if (theme === 'minimal') {
    return {
      name: 'minimal',
      label: 'MINIMAL / MONOCHROME',
      fontHeading: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', Arial, sans-serif",
      fontBody: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', Arial, sans-serif",
      fontMeta: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      ink: '#111111',
      muted: '#525252',
      surface: '#FFFFFF',
      paper: '#FFFFFF',
      primary: '#111111',
      accent: '#333333',
      rule: '#D4D4D4',
      subtleRow: '#FAFAFA',
    };
  }
  // modern (Swiss Editorial default)
  return {
    name: 'modern',
    label: 'MODERN / SWISS',
    fontHeading: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Helvetica Neue', Arial, sans-serif",
    fontBody: "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', Arial, sans-serif",
    fontMeta: "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif",
    ink: '#14201B',
    muted: '#44504B',
    surface: '#FBFBF8',
    paper: '#FFFFFF',
    primary: '#14201B',
    accent: '#6D56A4',
    rule: '#DCE0DD',
    subtleRow: '#FBFBF8',
  };
}

function pickTopScoredTheme(scoresObj, fallback) {
  if (!scoresObj) return fallback;
  let best = fallback;
  let bestVal = 0;
  for (const t of THEMES) {
    const val = Number(scoresObj[t] || 0);
    if (val > bestVal) {
      bestVal = val;
      best = t;
    }
  }
  return bestVal > 0 ? best : fallback;
}

export function resolveStyle({ profile, pack, theme, options = {} } = {}) {
  const safeProfile = profile && typeof profile === 'object' ? profile : defaultStyleProfile();
  const packOverride = pack && safeProfile.per_pack_overrides?.[pack.id] ? safeProfile.per_pack_overrides[pack.id] : {};
  const catScores = pack && safeProfile.category_scores?.[pack.category] ? safeProfile.category_scores[pack.category] : null;

  let chosenTheme = 'modern';
  if (theme && theme !== 'auto' && THEMES.includes(theme)) {
    chosenTheme = theme;
  } else if (packOverride.theme && THEMES.includes(packOverride.theme)) {
    chosenTheme = packOverride.theme;
  } else {
    chosenTheme = pickTopScoredTheme(catScores, safeProfile.default_theme || 'modern');
  }

  const tokens = getThemeTokens(chosenTheme);
  const density = DENSITIES.includes(options.density)
    ? options.density
    : (DENSITIES.includes(packOverride.density) ? packOverride.density : (safeProfile.density || 'balanced'));
  const scaleKey = Object.prototype.hasOwnProperty.call(TYPO_SCALES, options.typography_scale)
    ? options.typography_scale
    : (Object.prototype.hasOwnProperty.call(TYPO_SCALES, safeProfile.typography_scale) ? safeProfile.typography_scale : 'standard');

  const rawPrimary = options.primary_hex || packOverride.primary_hex || safeProfile.palette?.primary_hex || tokens.primary;
  const primaryHex = HEX_RE.test(String(rawPrimary)) ? String(rawPrimary).toUpperCase() : tokens.primary;
  const rawAccent = options.accent_hex || safeProfile.palette?.accent_hex || tokens.accent;
  const accentHex = HEX_RE.test(String(rawAccent)) ? String(rawAccent).toUpperCase() : tokens.accent;

  return {
    theme: chosenTheme,
    tokens,
    density,
    scale: TYPO_SCALES[scaleKey],
    typography_scale: scaleKey,
    primary_hex: primaryHex,
    accent_hex: accentHex,
    organization: options.organization || safeProfile.brand_identity?.organization || '',
    logo_data_uri: options.logo_data_uri || safeProfile.brand_identity?.logo_data_uri || '',
    logo_https_url: options.logo_https_url || '',
    signature_text: options.signature_text ?? safeProfile.brand_identity?.signature_text ?? '',
    seal_stamp_text: options.seal_stamp_text ?? safeProfile.brand_identity?.seal_stamp_text ?? '',
    footer_text: options.footer_text ?? safeProfile.brand_identity?.footer_text ?? '',
    zebra_tint: safeProfile.table_style?.zebra_tint || 'subtle',
  };
}

function cloneProfile(p) {
  const checked = validateStyleProfile(p);
  return checked.ok ? JSON.parse(JSON.stringify(checked.profile)) : defaultStyleProfile();
}

function detectFeedbackCues(text) {
  const lower = String(text || '').toLowerCase();
  const out = {};
  if (/고풍|클래식|전통|classic|heritage|archival|serif|명조/.test(lower)) out.theme = 'classic';
  else if (/미래|사이버|테크|futuristic|telemetry|tech|avant/.test(lower)) out.theme = 'futuristic';
  else if (/미니멀|흑백|심플|minimal|monochrome|clean/.test(lower)) out.theme = 'minimal';
  else if (/현대|스위스|모던|modern|swiss|editorial/.test(lower)) out.theme = 'modern';

  if (/여백\s*넓|널널|airy|spacious/.test(lower)) out.density = 'airy';
  else if (/콤팩트|촘촘|compact|dense|tight/.test(lower)) out.density = 'compact';
  else if (/balanced|보통/.test(lower)) out.density = 'balanced';

  if (/글씨\s*작|세밀|refined|smaller|compact font/.test(lower)) out.typography_scale = 'refined';
  else if (/글씨\s*크|크게|bold|larger/.test(lower)) out.typography_scale = 'bold';

  const hexMatch = String(text || '').match(/#[0-9A-Fa-f]{6}/);
  if (hexMatch) out.primary_hex = hexMatch[0].toUpperCase();

  if (/직인|낙관|seal|stamp/.test(lower)) out.wants_seal = true;
  return out;
}

export function learnStyleFeedback(currentProfile, feedback = {}) {
  const profile = cloneProfile(currentProfile || defaultStyleProfile());
  const changes = [];
  const cues = feedback.text ? detectFeedbackCues(feedback.text) : {};

  const targetTheme = THEMES.includes(feedback.theme) ? feedback.theme : cues.theme;
  const targetCat = CATEGORIES.includes(feedback.category) ? feedback.category : null;
  const delta = feedback.reinforce ? 0.25 : (feedback.accepted ? 0.6 : 1.0);

  if (targetTheme) {
    if (targetCat) {
      const bucket = profile.category_scores[targetCat];
      for (const t of THEMES) {
        bucket[t] = Number((bucket[t] * 0.85).toFixed(4));
      }
      bucket[targetTheme] = Number((bucket[targetTheme] + delta).toFixed(4));
      changes.push(`category_scores.${targetCat}.${targetTheme}+=${delta}`);
    } else {
      profile.default_theme = targetTheme;
      changes.push(`default_theme=${targetTheme}`);
    }
    if (feedback.pack_id && /^[a-z][a-z0-9_]{1,40}$/.test(feedback.pack_id) && !feedback.reinforce) {
      profile.per_pack_overrides[feedback.pack_id] = {
        ...(profile.per_pack_overrides[feedback.pack_id] || {}),
        theme: targetTheme,
      };
      changes.push(`per_pack_overrides.${feedback.pack_id}.theme=${targetTheme}`);
    }
  }

  const targetDensity = DENSITIES.includes(feedback.density) ? feedback.density : cues.density;
  if (targetDensity) {
    profile.density = targetDensity;
    changes.push(`density=${targetDensity}`);
  }

  const targetScale = Object.prototype.hasOwnProperty.call(TYPO_SCALES, feedback.typography_scale)
    ? feedback.typography_scale
    : cues.typography_scale;
  if (targetScale) {
    profile.typography_scale = targetScale;
    changes.push(`typography_scale=${targetScale}`);
  }

  const primaryHex = HEX_RE.test(String(feedback.primary_hex || ''))
    ? String(feedback.primary_hex).toUpperCase()
    : cues.primary_hex;
  if (primaryHex) {
    profile.palette.primary_hex = primaryHex;
    changes.push(`palette.primary_hex=${primaryHex}`);
  }

  if (HEX_RE.test(String(feedback.accent_hex || ''))) {
    profile.palette.accent_hex = String(feedback.accent_hex).toUpperCase();
    changes.push(`palette.accent_hex=${profile.palette.accent_hex}`);
  }

  if (typeof feedback.seal_stamp_text === 'string' && feedback.seal_stamp_text.trim()) {
    profile.brand_identity.seal_stamp_text = feedback.seal_stamp_text.trim().slice(0, MAX_SEAL_CHARS);
    changes.push('brand_identity.seal_stamp_text updated');
  } else if (cues.wants_seal && !profile.brand_identity.seal_stamp_text) {
    profile.brand_identity.seal_stamp_text = 'VERIFIED';
    changes.push('brand_identity.seal_stamp_text=VERIFIED');
  }

  if (feedback.reinforce || feedback.accepted) {
    profile.history_count = (profile.history_count || 0) + 1;
  }

  const finalCheck = validateStyleProfile(profile);
  if (!finalCheck.ok) {
    throw new SheetPressError('E_INVALID_INPUT', { error: finalCheck.error });
  }
  return { profile: finalCheck.profile, changes };
}
