import fs from 'node:fs';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  McpError,
  ErrorCode,
} from '@modelcontextprotocol/sdk/types.js';
import {
  COMPACT_INLINE_MAX_BYTES,
  utf8ByteLength,
  bundleArtifactBytes,
  SheetPressError,
  toMcpErrorResult,
  TOOL_DEFINITIONS,
  MCP_PROMPTS,
  getMcpPrompt,
  MCP_RESOURCES,
  readMcpResource,
  listPacks,
  getPack,
  ingestNormalize,
  calcAudit,
  renderDocumentHtml,
  renderThemePreviewMatrix,
  exportBundle,
  defaultStyleProfile,
  learnStyleFeedback,
  resolveStyle,
  validateStyleProfile,
  createDatasetStore,
  estimateTokenEconomics,
  finalizeTokenEconomics,
  buildFreeTierLimitHint,
  summarizeIngestCompact,
  summarizeAuditCompact,
  summarizeRenderCompact,
  derivePostAuditHeaders,
  resolvePipelineRows,
} from '@sheetpress/office-kernel';
import { loadStyleProfile, saveStyleProfile } from './profile-store.js';
import { recordTokenSavings } from './savings-ledger.js';
import { renderLocalPdf, writeExclusiveFile } from './local-pdf.js';
import { resolveLocalEntitlement } from './entitlement.js';

const SERVER_VERSION = '1.0.2';
const defaultDatasetStore = createDatasetStore();

function okJsonResult(payload, onFinalized = null) {
  const finalized = finalizeTokenEconomics(payload);
  if (typeof onFinalized === 'function') {
    onFinalized(finalized.payload);
  }
  return {
    content: [{ type: 'text', text: finalized.text }],
  };
}

function readLocalInputFile(outDir, relPath, maxBytes = 262144, { forceBinary = false } = {}) {
  if (!outDir) {
    throw new SheetPressError('E_OUT_DIR_REQUIRED', {
      error: 'Reading input_path requires an operator-pinned directory via --out-dir or SHEETPRESS_OUT_DIR.',
    });
  }
  if (typeof relPath !== 'string' || !relPath.trim() || path.isAbsolute(relPath)) {
    throw new SheetPressError('E_PATH_ESCAPE', {
      error: 'input_path must be a relative path inside the pinned --out-dir.',
    });
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync(outDir);
  } catch {
    throw new SheetPressError('E_INVALID_OUT_DIR', {
      error: 'Configured --out-dir is invalid or inaccessible.',
    });
  }
  const candidate = path.resolve(realRoot, relPath);
  const lexRel = path.relative(realRoot, candidate);
  if (!lexRel || lexRel.startsWith('..') || path.isAbsolute(lexRel)) {
    throw new SheetPressError('E_PATH_ESCAPE', {
      error: `input_path "${relPath}" escapes the pinned --out-dir.`,
    });
  }
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `input_path "${relPath}" was not found inside the pinned --out-dir.`,
      });
    }
    throw new SheetPressError('E_PATH_ESCAPE', {
      error: `Unable to safely resolve input_path "${relPath}" inside the pinned --out-dir.`,
    });
  }
  const rel = path.relative(realRoot, realFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new SheetPressError('E_PATH_ESCAPE', {
      error: `input_path "${relPath}" escapes the pinned --out-dir.`,
    });
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  let buf;
  try {
    fd = fs.openSync(realFile, openFlags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `input_path "${relPath}" is not a regular file.`,
      });
    }
    if (stat.size > maxBytes) {
      throw new SheetPressError('E_PAYLOAD_TOO_LARGE', {
        error: `input_path "${relPath}" (${stat.size} bytes) exceeds ${maxBytes} byte cap.`,
      });
    }
    const chunks = [];
    const chunkBuf = Buffer.allocUnsafe(Math.min(65536, maxBytes + 1));
    let total = 0;
    while (total <= maxBytes) {
      const n = fs.readSync(fd, chunkBuf, 0, Math.min(chunkBuf.length, maxBytes + 1 - total), null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) {
        throw new SheetPressError('E_PAYLOAD_TOO_LARGE', {
          error: `input_path "${relPath}" exceeds ${maxBytes} byte cap.`,
        });
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }
    buf = Buffer.concat(chunks, total);
  } catch (err) {
    if (err instanceof SheetPressError) throw err;
    if (err && typeof err === 'object' && err.code === 'ENOENT') {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `input_path "${relPath}" was not found inside the pinned --out-dir.`,
      });
    }
    if (err && typeof err === 'object' && err.code === 'ELOOP') {
      throw new SheetPressError('E_PATH_ESCAPE', {
        error: `input_path "${relPath}" must not follow symlinks.`,
      });
    }
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Unable to read input_path "${relPath}" inside the pinned --out-dir.`,
    });
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  const isXlsx = forceBinary || /\.xlsx$/i.test(realFile);
  return {
    isXlsx,
    data: isXlsx ? new Uint8Array(buf) : buf.toString('utf8'),
  };
}

function materializeLocalInputArgs(rawArgs, outDir, ent, { allowRowKey = false } = {}) {
  if (rawArgs.input_path === undefined || rawArgs.input_path === null || rawArgs.input_path === '') {
    return rawArgs;
  }
  const hasOtherSource =
    Boolean(rawArgs.dataset_ref) ||
    (rawArgs.raw_data !== undefined && rawArgs.raw_data !== null) ||
    Array.isArray(rawArgs.rows) ||
    (allowRowKey && rawArgs.row !== undefined && rawArgs.row !== null);
  if (hasOtherSource) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: 'Specify only one input source (input_path, dataset_ref, raw_data, rows, or row).',
    });
  }
  const rawFmt = String(rawArgs.raw_format || '').toLowerCase();
  const loaded = readLocalInputFile(outDir, rawArgs.input_path, ent.max_bytes, {
    forceBinary: rawFmt === 'xlsx',
  });
  const next = { ...rawArgs };
  delete next.input_path;
  next.raw_data = loaded.data;
  next.raw_format = loaded.isXlsx && (!rawFmt || rawFmt === 'auto') ? 'xlsx' : (rawArgs.raw_format || 'auto');
  return next;
}

function enrichLimitError(err, ent) {
  if (
    ent.plan === 'free' &&
    err instanceof SheetPressError &&
    (err.code === 'E_ROW_LIMIT' || err.code === 'E_PAYLOAD_TOO_LARGE')
  ) {
    return new SheetPressError(err.code, {
      error: err.error,
      hint: buildFreeTierLimitHint(err.error),
      details: err.details,
    });
  }
  return err;
}

const LOCAL_TOOL_HANDLERS = Object.freeze({
  async sheetpress_list_packs(rawArgs, { ent, onFinalized }) {
    const packs = listPacks(rawArgs);
    return okJsonResult({
      ok: true,
      count: packs.length,
      packs,
      token_economics: estimateTokenEconomics({ rowCount: 0, docCount: 0, plan: ent.plan }),
    }, onFinalized);
  },

  async sheetpress_ingest_normalize(rawArgs, { outDir, datasetStore, nowMs, ent, onFinalized }) {
    let data = rawArgs.data;
    let format = rawArgs.format || 'auto';
    const hasInputPath = rawArgs.input_path !== undefined && rawArgs.input_path !== null && rawArgs.input_path !== '';
    const hasData = rawArgs.data !== undefined && rawArgs.data !== null;
    if (hasInputPath && hasData) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: 'Specify only one input source (input_path or data).',
      });
    }
    if (hasInputPath) {
      const loaded = readLocalInputFile(outDir, rawArgs.input_path, ent.max_bytes, {
        forceBinary: String(format).toLowerCase() === 'xlsx',
      });
      data = loaded.data;
      if (loaded.isXlsx && format === 'auto') format = 'xlsx';
    } else if (!hasData) {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: 'Provide data or input_path.',
      });
    }
    const res = ingestNormalize({
      ...rawArgs,
      format,
      data,
      max_rows: ent.row_limit,
      max_bytes: ent.max_bytes,
    });
    const datasetRef = datasetStore.put(
      {
        rows: res.normalized_rows,
        headers: res.headers,
        detected_pack: res.detected_pack,
        mapping: res.mapping,
        input_sha256: res.input_sha256 || null,
      },
      nowMs
    );
    if (rawArgs.compact) {
      return okJsonResult(summarizeIngestCompact(res, datasetRef, ent.plan), onFinalized);
    }
    return okJsonResult({
      ...res,
      dataset_ref: datasetRef,
      token_economics: estimateTokenEconomics({
        rowCount: res.stats?.row_count ?? res.normalized_rows?.length ?? 0,
        deliveredInline: true,
        plan: ent.plan,
      }),
    }, onFinalized);
  },

  async sheetpress_calc_audit(rawArgs, { outDir, datasetStore, nowMs, ent, onFinalized }) {
    const effectiveArgs = materializeLocalInputArgs(rawArgs, outDir, ent);
    const resolved = resolvePipelineRows({
      rawArgs: effectiveArgs,
      ent,
      datasetStore,
      nowMs,
      requireRows: true,
    });
    const res = calcAudit({
      rows: resolved.rows,
      pack_id: effectiveArgs.pack_id || resolved.detected_pack || undefined,
      mapping: effectiveArgs.mapping || (Object.keys(resolved.mapping).length > 0 ? resolved.mapping : undefined),
      rules: effectiveArgs.rules,
      max_rows: ent.row_limit,
    });
    const mergedHeaders = derivePostAuditHeaders(resolved.headers, res.computed_rows, effectiveArgs.rules);
    const datasetRef = datasetStore.put(
      {
        rows: res.computed_rows,
        headers: mergedHeaders,
        detected_pack: effectiveArgs.pack_id || resolved.detected_pack,
        mapping: effectiveArgs.mapping || resolved.mapping,
        input_sha256: resolved.input_sha256 || null,
        audit_summary: {
          currency: res.currency,
          totals: res.totals || null,
          rounding_residual: res.rounding_residual || null,
          rounding_residual_micro: res.rounding_residual_micro || null,
          aggregations: res.aggregations || null,
          summary: res.summary || null,
        },
      },
      nowMs
    );
    if (effectiveArgs.compact) {
      return okJsonResult(summarizeAuditCompact(res, datasetRef, ent.plan, resolved.input_sha256), onFinalized);
    }
    return okJsonResult({
      ...res,
      dataset_ref: datasetRef,
      ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
      token_economics: estimateTokenEconomics({
        rowCount: res.summary?.row_count ?? res.computed_rows?.length ?? 0,
        rawRowsTokensAvoided: resolved.rawRowsTokensAvoided,
        deliveredInline: true,
        plan: ent.plan,
      }),
    }, onFinalized);
  },

  async sheetpress_style_profile(rawArgs, { profilePath }) {
    const action = rawArgs.action || 'get';
    if (action === 'reset') {
      const fresh = saveStyleProfile(defaultStyleProfile(), profilePath);
      return okJsonResult({ ok: true, action: 'reset', profile: fresh });
    }
    const current = loadStyleProfile(profilePath);
    if (action === 'get') {
      const pack = rawArgs.pack_id ? getPack(rawArgs.pack_id) : null;
      const resolved = pack ? resolveStyle({ profile: current, pack, theme: 'auto' }) : null;
      return okJsonResult({
        ok: true,
        action: 'get',
        profile: current,
        ...(resolved ? { effective: { theme: resolved.theme, density: resolved.density, primary_hex: resolved.primary_hex } } : {}),
      });
    }
    if (action === 'set') {
      const check = validateStyleProfile(rawArgs.profile);
      if (!check.ok) throw new SheetPressError('E_INVALID_INPUT', { error: check.error });
      const saved = saveStyleProfile(check.profile, profilePath);
      return okJsonResult({ ok: true, action: 'set', profile: saved });
    }
    if (action === 'learn_feedback') {
      const learned = learnStyleFeedback(current, {
        ...(rawArgs.feedback || {}),
        ...(rawArgs.category ? { category: rawArgs.category } : {}),
        ...(rawArgs.pack_id ? { pack_id: rawArgs.pack_id } : {}),
      });
      const saved = saveStyleProfile(learned.profile, profilePath);
      return okJsonResult({ ok: true, action: 'learn_feedback', changes: learned.changes, profile: saved });
    }
    if (action === 'preview_matrix') {
      const matrix = renderThemePreviewMatrix({
        pack_id: rawArgs.pack_id || 'invoice',
        row: rawArgs.row,
        brief: rawArgs.brief,
        options: rawArgs.options,
      });
      return okJsonResult(matrix);
    }
    throw new SheetPressError('E_INVALID_INPUT', { error: `Unknown style_profile action: ${action}` });
  },

  async sheetpress_render_document(rawArgs, { outDir, profilePath, datasetStore, nowMs, ent, ctx, onFinalized }) {
    const format = rawArgs.format || 'html';
    const writeToDisk = Boolean(rawArgs.write_to_disk);
    if (writeToDisk && !outDir) {
      throw new SheetPressError('E_OUT_DIR_REQUIRED');
    }
    const effectiveArgs = materializeLocalInputArgs(rawArgs, outDir, ent, { allowRowKey: true });
    const hasPipelineInput =
      Boolean(effectiveArgs.dataset_ref) ||
      (effectiveArgs.raw_data !== undefined && effectiveArgs.raw_data !== null) ||
      Array.isArray(effectiveArgs.rows);
    const resolved = hasPipelineInput
      ? resolvePipelineRows({ rawArgs: effectiveArgs, ent, datasetStore, nowMs })
      : { rows: undefined, detected_pack: effectiveArgs.pack_id || null, audit_summary: null, rawRowsTokensAvoided: 0, input_sha256: null };

    const targetRows = resolved.rows;
    if (Array.isArray(targetRows) && targetRows.length > ent.row_limit) {
      throw new SheetPressError('E_ROW_LIMIT', {
        error: `Row count ${targetRows.length} exceeds limit ${ent.row_limit}.`,
      });
    }
    const payloadBytes = utf8ByteLength({
      rows: targetRows ?? null,
      row: effectiveArgs.row ?? null,
      brief: effectiveArgs.brief ?? null,
      options: effectiveArgs.options ?? null,
    });
    if (payloadBytes > ent.max_bytes) {
      throw new SheetPressError('E_PAYLOAD_TOO_LARGE', {
        error: `Render payload (${payloadBytes} bytes) exceeds ${ent.max_bytes} byte cap.`,
      });
    }

    if (effectiveArgs.preview_themes) {
      const matrix = renderThemePreviewMatrix({
        pack_id: effectiveArgs.pack_id || resolved.detected_pack || 'invoice',
        row: effectiveArgs.row || (Array.isArray(targetRows) ? targetRows[0] : undefined),
        brief: effectiveArgs.brief,
        options: effectiveArgs.options,
      });
      const matrixHtmlBytes = utf8ByteLength(matrix.html);
      if (writeToDisk) {
        const outPath = writeExclusiveFile(outDir, effectiveArgs.filename || 'theme-preview.html', '.html', matrix.html);
        return okJsonResult({
          ok: true,
          ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
          format: 'html_file',
          output_path: outPath,
          themes: matrix.themes,
          token_economics: estimateTokenEconomics({
            rowCount: 1,
            docCount: 3,
            artifactBytes: matrixHtmlBytes,
            omittedBytes: matrixHtmlBytes,
            deliveredInline: false,
            plan: ent.plan,
          }),
        }, onFinalized);
      }
      return okJsonResult({
        ...matrix,
        ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
        token_economics: estimateTokenEconomics({
          rowCount: 1,
          docCount: 3,
          artifactBytes: matrixHtmlBytes,
          deliveredInline: true,
          plan: ent.plan,
        }),
      }, onFinalized);
    }

    const storedProfile = effectiveArgs.style_profile || loadStyleProfile(profilePath);
    const renderArgs = {
      ...effectiveArgs,
      pack_id: effectiveArgs.pack_id || resolved.detected_pack || undefined,
      ...(Array.isArray(targetRows) ? { rows: targetRows } : {}),
      style_profile: storedProfile,
      reinforce: effectiveArgs.reinforce !== false,
      options: {
        ...(effectiveArgs.options || {}),
        plan: ent.plan,
        branding_removed: ent.branding_removed,
        headless_csp: format === 'pdf_base64' ? true : Boolean(effectiveArgs.options?.headless_csp),
      },
    };
    delete renderArgs.dataset_ref;
    delete renderArgs.input_path;
    delete renderArgs.raw_data;
    delete renderArgs.raw_format;
    delete renderArgs.calc_rules;
    delete renderArgs.compact;

    const rendered = renderDocumentHtml(renderArgs);
    const renderedHtmlBytes = rendered.documents.reduce(
      (acc, doc) => acc + utf8ByteLength(doc.html),
      0
    );
    const rowCount = Array.isArray(targetRows) ? targetRows.length : 1;

    if (rendered.updated_profile && !effectiveArgs.style_profile) {
      saveStyleProfile(rendered.updated_profile, profilePath);
    }

    if (rendered.documents.length === 0) {
      const emptyTe = estimateTokenEconomics({
        rowCount: 0,
        docCount: 0,
        artifactBytes: 0,
        deliveredInline: !writeToDisk,
        plan: ent.plan,
      });
      if (format === 'pdf_base64') {
        return okJsonResult({
          ok: true,
          ...(effectiveArgs.compact ? { compact: true, document_count: 0 } : {}),
          ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
          format: 'pdf_results',
          results: [],
          warnings: rendered.warnings,
          branding_removed: rendered.branding_removed,
          metered_count: 0,
          ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
          token_economics: emptyTe,
        }, onFinalized);
      }
      if (writeToDisk) {
        return okJsonResult({
          ok: true,
          ...(effectiveArgs.compact ? { compact: true, document_count: 0 } : {}),
          ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
          format: 'html_files',
          files: [],
          warnings: rendered.warnings,
          metered_count: 0,
          ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
          token_economics: emptyTe,
        }, onFinalized);
      }
    }

    if (format === 'pdf_base64') {
      const pdfResults = [];
      let totalPdfBytes = 0;
      for (let i = 0; i < rendered.documents.length; i++) {
        const doc = rendered.documents[i];
        const fname = rendered.documents.length === 1 && effectiveArgs.filename
          ? effectiveArgs.filename
          : doc.suggested_filename;
        const out = await renderLocalPdf({
          html: doc.html,
          outRoot: writeToDisk ? outDir : null,
          filename: fname,
          chromePathOverride: ctx.chromePathOverride,
        });
        totalPdfBytes += Number(out.bytes) || 0;
        const item = { ...out, template_id: doc.template_id, theme: doc.theme, has_cjk: doc.has_cjk };
        if (writeToDisk && effectiveArgs.compact) {
          delete item.pdf_base64;
        }
        pdfResults.push(item);
      }
      const isOffContextPdf = writeToDisk && Boolean(effectiveArgs.compact);
      const pdfTokenEconomics = estimateTokenEconomics({
        rowCount,
        docCount: rendered.documents.length,
        artifactBytes: renderedHtmlBytes,
        omittedBytes: isOffContextPdf ? renderedHtmlBytes : 0,
        pdfBytes: totalPdfBytes,
        deliveredInline: !isOffContextPdf,
        plan: ent.plan,
      });
      const pdfPayload = {
        ok: true,
        ...(effectiveArgs.compact ? { compact: true, document_count: pdfResults.length } : {}),
        ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
        format: 'pdf_results',
        results: pdfResults,
        warnings: rendered.warnings,
        branding_removed: rendered.branding_removed,
        metered_count: rendered.metered_count,
        ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
        token_economics: pdfTokenEconomics,
      };
      const finalized = finalizeTokenEconomics(pdfPayload);
      if (effectiveArgs.compact) {
        const maxInlineBytes = COMPACT_INLINE_MAX_BYTES['local'];
        if (finalized.bytes > maxInlineBytes) {
          throw new SheetPressError('E_OUTPUT_TOO_LARGE', {
            error: `Compact PDF payload (${finalized.bytes} bytes) exceeds inline cap (${maxInlineBytes} bytes). Pass write_to_disk=true with --out-dir.`,
            details: { actual_bytes: finalized.bytes, max_bytes: maxInlineBytes },
          });
        }
      }
      if (typeof onFinalized === 'function') onFinalized(finalized.payload);
      return { content: [{ type: 'text', text: finalized.text }] };
    }

    if (writeToDisk) {
      const written = rendered.documents.map((doc) => {
        const fname = rendered.documents.length === 1 && effectiveArgs.filename
          ? effectiveArgs.filename
          : doc.suggested_filename.replace(/\.pdf$/i, '.html');
        return {
          output_path: writeExclusiveFile(outDir, fname, '.html', doc.html),
          template_id: doc.template_id,
          theme: doc.theme,
        };
      });
      return okJsonResult({
        ok: true,
        ...(effectiveArgs.compact ? { compact: true, document_count: written.length } : {}),
        ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
        format: 'html_files',
        files: written,
        warnings: rendered.warnings,
        ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
        token_economics: estimateTokenEconomics({
          rowCount,
          docCount: rendered.documents.length,
          artifactBytes: renderedHtmlBytes,
          omittedBytes: renderedHtmlBytes,
          deliveredInline: false,
          plan: ent.plan,
        }),
      }, onFinalized);
    }

    const inlineTokenEconomics = estimateTokenEconomics({
      rowCount,
      docCount: rendered.documents.length,
      artifactBytes: renderedHtmlBytes,
      deliveredInline: true,
      plan: ent.plan,
    });

    if (effectiveArgs.compact) {
      return okJsonResult(
        summarizeRenderCompact(rendered, {
          auditSummary: resolved.audit_summary,
          tokenEconomics: inlineTokenEconomics,
          inputSha256: resolved.input_sha256,
          maxInlineBytes: COMPACT_INLINE_MAX_BYTES['local'],
        }),
        onFinalized
      );
    }

    return okJsonResult({
      ...rendered,
      ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
      ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
      token_economics: inlineTokenEconomics,
    }, onFinalized);
  },

  async sheetpress_export_bundle(rawArgs, { outDir, datasetStore, nowMs, ent, onFinalized }) {
    const writeToDisk = Boolean(rawArgs.write_to_disk);
    if (writeToDisk && !outDir) {
      throw new SheetPressError('E_OUT_DIR_REQUIRED');
    }
    const effectiveArgs = materializeLocalInputArgs(rawArgs, outDir, ent);
    const resolved = resolvePipelineRows({
      rawArgs: effectiveArgs,
      ent,
      datasetStore,
      nowMs,
      requireRows: true,
    });
    const bundle = exportBundle({
      rows: resolved.rows,
      headers: effectiveArgs.headers || resolved.headers,
      pack_id: effectiveArgs.pack_id || resolved.detected_pack || undefined,
      targets: effectiveArgs.targets,
      sheet_name: effectiveArgs.sheet_name,
      csv_bom: effectiveArgs.csv_bom,
      email_options: effectiveArgs.email_options,
      max_rows: ent.row_limit,
    });
    const { writtenBytes, textBytes, omittedInlineBytes } = bundleArtifactBytes(bundle);
    const xlsxBuf = bundle.xlsx_base64 ? Buffer.from(bundle.xlsx_base64, 'base64') : null;

    if (writeToDisk) {
      const base = effectiveArgs.filename || effectiveArgs.sheet_name || effectiveArgs.pack_id || resolved.detected_pack || 'export';
      const written = {};
      if (xlsxBuf) {
        written.xlsx = writeExclusiveFile(outDir, base, '.xlsx', xlsxBuf);
      }
      if (bundle.csv) {
        written.csv = writeExclusiveFile(outDir, base, '.csv', bundle.csv);
      }
      if (bundle.tsv) {
        written.tsv = writeExclusiveFile(outDir, base, '.tsv', bundle.tsv);
      }
      return okJsonResult({
        ok: true,
        ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
        written,
        row_count: bundle.row_count,
        headers: bundle.headers,
        ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
        token_economics: estimateTokenEconomics({
          rowCount: bundle.row_count || resolved.rows.length,
          artifactBytes: writtenBytes,
          omittedBytes: omittedInlineBytes,
          deliveredInline: false,
          plan: ent.plan,
        }),
      }, onFinalized);
    }
    const inlineExportPayload = {
      ...bundle,
      ...(resolved.input_sha256 ? { input_sha256: resolved.input_sha256 } : {}),
      ...(resolved.audit_summary ? { audit_summary: resolved.audit_summary } : {}),
      token_economics: estimateTokenEconomics({
        rowCount: bundle.row_count || resolved.rows.length,
        artifactBytes: writtenBytes,
        inlineTextBytes: textBytes,
        rawRowsTokensAvoided: resolved.rawRowsTokensAvoided,
        deliveredInline: true,
        plan: ent.plan,
      }),
    };
    const finalizedExport = finalizeTokenEconomics(inlineExportPayload);
    if (effectiveArgs.compact) {
      const maxInlineBytes = COMPACT_INLINE_MAX_BYTES['local'];
      if (finalizedExport.bytes > maxInlineBytes) {
        throw new SheetPressError('E_OUTPUT_TOO_LARGE', {
          error: `Compact inline export output (${finalizedExport.bytes} bytes) exceeds ${maxInlineBytes} byte cap.`,
          hint: 'Retry with write_to_disk=true (and --out-dir) to keep replies under the compact cap.',
          details: { actual_bytes: finalizedExport.bytes, max_bytes: maxInlineBytes },
        });
      }
    }
    if (typeof onFinalized === 'function') onFinalized(finalizedExport.payload);
    return { content: [{ type: 'text', text: finalizedExport.text }] };
  },
});

export async function dispatchLocalTool(name, rawArgs = {}, ctx = {}) {
  const outDir = ctx.outDir || null;
  const profilePath = ctx.profilePath || null;
  const statsPath = ctx.statsPath || null;
  const shouldRecordStats = ctx.recordStats === true || (typeof statsPath === 'string' && statsPath.length > 0);
  const datasetStore = ctx.datasetStore || defaultDatasetStore;
  const nowMs = ctx.nowMs ?? Date.now();
  const ent = ctx.entitlement || await resolveLocalEntitlement();
  const onFinalized = shouldRecordStats
    ? (finalPayload) => {
        if (finalPayload?.token_economics) {
          recordTokenSavings(
            {
              toolName: name,
              tokenEconomics: finalPayload.token_economics,
              nowIso: new Date(nowMs).toISOString(),
            },
            statsPath || undefined
          );
        }
      }
    : null;

  try {
    if (!Object.hasOwn(LOCAL_TOOL_HANDLERS, name)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: `Unknown tool: ${name}` });
    }
    return await LOCAL_TOOL_HANDLERS[name](rawArgs, {
      outDir,
      profilePath,
      datasetStore,
      nowMs,
      ent,
      ctx,
      onFinalized,
    });
  } catch (err) {
    return toMcpErrorResult(enrichLimitError(err, ent));
  }
}

export function createSheetPressMcpServer({ outDir = null, profilePath = null, statsPath = null } = {}) {
  const sessionStore = createDatasetStore();
  const server = new Server(
    { name: 'sheetpress-mcp', version: SERVER_VERSION },
    { capabilities: { tools: {}, prompts: {}, resources: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return dispatchLocalTool(request.params.name, request.params.arguments || {}, {
      outDir,
      profilePath,
      statsPath,
      recordStats: true,
      datasetStore: sessionStore,
    });
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: MCP_PROMPTS,
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const prompt = getMcpPrompt(request.params.name, request.params.arguments || {});
    if (!prompt) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${request.params.name}`);
    }
    return prompt;
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: MCP_RESOURCES,
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const resource = readMcpResource(request.params.uri);
    if (!resource) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown resource URI: ${request.params.uri}`);
    }
    return resource;
  });

  return server;
}

export async function runStdioServer(opts = {}) {
  const server = createSheetPressMcpServer(opts);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
