import invoice from '../../packs/invoice.json' with { type: 'json' };
import quote from '../../packs/quote.json' with { type: 'json' };
import certificate from '../../packs/certificate.json' with { type: 'json' };
import receipt from '../../packs/receipt.json' with { type: 'json' };
import score_report from '../../packs/score_report.json' with { type: 'json' };
import event_ticket from '../../packs/event_ticket.json' with { type: 'json' };
import formal_letter from '../../packs/formal_letter.json' with { type: 'json' };
import row_summary from '../../packs/row_summary.json' with { type: 'json' };
import executive_brief from '../../packs/executive_brief.json' with { type: 'json' };

const ALL_PACKS = Object.freeze([
  invoice,
  quote,
  certificate,
  receipt,
  score_report,
  event_ticket,
  formal_letter,
  row_summary,
  executive_brief,
]);

const PACK_MAP = new Map(ALL_PACKS.map((pack) => [pack.id, pack]));

const VALID_CATEGORIES = new Set(['finance', 'education', 'events', 'operations', 'executive']);
const VALID_ARCHETYPES = new Set(['ledger', 'placard', 'folio', 'brief']);
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B55}]/u;

export function validatePack(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object') {
    return { ok: false, errors: ['pack must be an object'] };
  }
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(String(pack.id || ''))) {
    errors.push('invalid id');
  }
  if (!/^\d+\.\d+\.\d+$/.test(String(pack.version || ''))) {
    errors.push('invalid semver version');
  }
  if (!VALID_CATEGORIES.has(pack.category)) {
    errors.push('invalid category');
  }
  if (!Array.isArray(pack.locales) || pack.locales.length === 0) {
    errors.push('locales must be non-empty array');
  }
  if (!pack.title || typeof pack.title.en !== 'string' || typeof pack.title.ko !== 'string') {
    errors.push('title must include en and ko strings');
  }
  if (typeof pack.eyebrow !== 'string' || !pack.eyebrow.trim()) {
    errors.push('eyebrow required');
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(String(pack.accent_hex || ''))) {
    errors.push('accent_hex must match ^#[0-9A-Fa-f]{6}$');
  }
  if (!VALID_ARCHETYPES.has(pack.layout_archetype)) {
    errors.push('invalid layout_archetype');
  }
  if (pack.detection_priority !== null && !Number.isInteger(pack.detection_priority)) {
    errors.push('detection_priority must be integer or null');
  }
  if (!pack.header_aliases || typeof pack.header_aliases !== 'object') {
    errors.push('header_aliases must be an object');
  }
  if (!Array.isArray(pack.required_fields)) {
    errors.push('required_fields must be an array');
  }
  if (!Array.isArray(pack.sample_rows) || pack.sample_rows.length === 0) {
    errors.push('sample_rows must be non-empty array');
  }
  if (!Array.isArray(pack.invariants)) {
    errors.push('invariants must be an array');
  }
  if (EMOJI_RE.test(JSON.stringify(pack))) {
    errors.push('OS Unicode emoji forbidden in pack');
  }
  return { ok: errors.length === 0, errors };
}

export function listPacks(filter = {}) {
  const category = filter?.category ? String(filter.category).trim().toLowerCase() : '';
  const locale = filter?.locale ? String(filter.locale).trim().toLowerCase() : '';
  return ALL_PACKS.filter((p) => {
    if (category && p.category !== category) return false;
    if (locale && !p.locales.includes(locale)) return false;
    return true;
  });
}

export function getPack(packId) {
  const id = typeof packId === 'string' ? packId.trim().toLowerCase() : '';
  return PACK_MAP.get(id) || null;
}

export function getAutoDetectPacks() {
  return ALL_PACKS
    .filter((p) => p.detection_priority !== null && p.id !== 'row_summary')
    .slice()
    .sort((a, b) => a.detection_priority - b.detection_priority);
}
