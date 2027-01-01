/**
 * Closed SheetPress Office Kernel error registry, tier limits,
 * and MCP `isError: true` serializer matching core-worker conventions.
 */
export const TIERS = Object.freeze({
  free: Object.freeze({ rowLimit: 50, maxBytes: 262144, cloudPdfLimit: 0 }),
  personal: Object.freeze({ rowLimit: 500, maxBytes: 2097152, cloudPdfLimit: 1000 }),
  team: Object.freeze({ rowLimit: 500, maxBytes: 2097152, cloudPdfLimit: 5000 }),
  suite: Object.freeze({ rowLimit: 500, maxBytes: 2097152, cloudPdfLimit: 10000 }),
});

function makeErrorDef(code, httpStatus, error, error_ko, hint) {
  return Object.freeze({ code, httpStatus, error, error_ko, hint });
}

export const ERROR_CODES = Object.freeze({
  E_INVALID_INPUT: makeErrorDef(
    'E_INVALID_INPUT',
    400,
    'Invalid input payload.',
    '입력 데이터 형식이 올바르지 않습니다.',
    'Check the tool input schema and provide valid JSON fields.'
  ),
  E_ROW_LIMIT: makeErrorDef(
    'E_ROW_LIMIT',
    413,
    'Input exceeds the row limit for your current plan.',
    '현재 플랜의 최대 처리 행 수를 초과했습니다.',
    'Reduce rows per call or upgrade to Personal/Team for 500 rows/request.'
  ),
  E_PAYLOAD_TOO_LARGE: makeErrorDef(
    'E_PAYLOAD_TOO_LARGE',
    413,
    'Payload exceeds the byte size limit for your current plan.',
    '현재 플랜의 입력 용량 제한을 초과했습니다.',
    'Split the input batch or upgrade to Personal/Team for 2 MB/request.'
  ),
  E_PACK_UNKNOWN: makeErrorDef(
    'E_PACK_UNKNOWN',
    404,
    'Requested template pack does not exist.',
    '요청한 문서 템플릿 팩을 찾을 수 없습니다.',
    'Call sheetpress_list_packs to list valid pack IDs or omit pack_id for auto-detection.'
  ),
  E_XLSX_BOUNDS: makeErrorDef(
    'E_XLSX_BOUNDS',
    413,
    'XLSX archive exceeds decompression safety bounds.',
    'XLSX 파일이 압축 해제 안전 한도를 초과했습니다.',
    'Provide a smaller workbook (<= 5 MB compressed, <= 64 entries, <= 10 MB/entry, <= 16 MB total).'
  ),
  E_XLSX_UNSAFE_XML: makeErrorDef(
    'E_XLSX_UNSAFE_XML',
    400,
    'XLSX XML contains forbidden DTD or ENTITY declarations.',
    'XLSX XML에 허용되지 않는 DTD 또는 ENTITY 선언이 포함되어 있습니다.',
    'Re-save the workbook cleanly without XML entity declarations.'
  ),
  E_UNSAFE_NUMBER: makeErrorDef(
    'E_UNSAFE_NUMBER',
    400,
    'Unsafe numeric value rejected to prevent floating-point drift.',
    '부동소수점 오차 방지를 위해 안전하지 않은 숫자 입력이 거부되었습니다.',
    'Pass monetary values as exact decimal strings (e.g. "9007199254740993").'
  ),
  E_AMBIGUOUS_NUMBER: makeErrorDef(
    'E_AMBIGUOUS_NUMBER',
    400,
    'Ambiguous locale number format encountered in strict mode.',
    '엄격 모드에서 모호한 숫자 표기 형식이 감지되었습니다.',
    'Specify number_locale ("en", "ko", or "eu") or pass canonical decimal strings.'
  ),
  E_OUT_DIR_REQUIRED: makeErrorDef(
    'E_OUT_DIR_REQUIRED',
    400,
    'Disk writes require an operator-pinned output directory.',
    '파일 저장을 위해서는 서버 시작 시 출력 폴더가 고정되어 있어야 합니다.',
    'Start sheetpress-mcp with --out-dir <abs_dir> or omit write_to_disk for inline output.'
  ),
  E_INVALID_OUT_DIR: makeErrorDef(
    'E_INVALID_OUT_DIR',
    400,
    'Configured output directory is invalid or not writable.',
    '지정된 출력 폴더가 유효하지 않거나 쓸 수 없습니다.',
    'Provide an existing absolute directory path via --out-dir or SHEETPRESS_OUT_DIR.'
  ),
  E_PATH_ESCAPE: makeErrorDef(
    'E_PATH_ESCAPE',
    400,
    'Target path escapes the pinned output directory or follows a symlink.',
    '대상 경로가 허용된 출력 폴더를 벗어나거나 심볼릭 링크를 참조합니다.',
    'Use a plain filename without path traversal or symlinks inside the pinned directory.'
  ),
  E_PLAN_REQUIRED: makeErrorDef(
    'E_PLAN_REQUIRED',
    402,
    'Remote cloud PDF rendering requires a paid SheetPress plan or free local @sheetpress/mcp.',
    '원격 클라우드 PDF 생성은 유료 플랜 또는 무료 로컬 @sheetpress/mcp가 필요합니다.',
    'Run locally with npx -y @sheetpress/mcp, run "npx -y -p @sheetpress/mcp sheetpress upgrade", or visit https://usesheetpress.com/mcp.html'
  ),
  E_QUOTA_EXCEEDED: makeErrorDef(
    'E_QUOTA_EXCEEDED',
    429,
    'Monthly cloud PDF quota has been exhausted.',
    '이번 달 원격 클라우드 PDF 사용 한도를 초과했습니다.',
    'Render locally for free with npx -y @sheetpress/mcp or wait until next UTC month reset.'
  ),
  E_AUTH: makeErrorDef(
    'E_AUTH',
    401,
    'API key or license key is invalid, expired, or revoked.',
    'API 키 또는 라이선스 키가 유효하지 않거나 만료·폐기되었습니다.',
    'Check SHEETPRESS_API_KEY or retrieve your active key from the Polar Customer Portal.'
  ),
  E_RENDER_TIMEOUT: makeErrorDef(
    'E_RENDER_TIMEOUT',
    504,
    'PDF rendering timed out.',
    'PDF 렌더링 시간이 초과되었습니다.',
    'Reduce batch size or retry with format="html".'
  ),
  E_BROWSER_SATURATED: makeErrorDef(
    'E_BROWSER_SATURATED',
    429,
    'Remote browser renderer is temporarily saturated.',
    '원격 브라우저 렌더러가 일시적으로 혼잡합니다.',
    'Retry shortly or use local npx -y @sheetpress/mcp for instant zero-queue rendering.'
  ),
  E_BILLING_UPSTREAM: makeErrorDef(
    'E_BILLING_UPSTREAM',
    503,
    'Billing verification service is temporarily unavailable.',
    '결제 권한 확인 서버에 일시적으로 연결할 수 없습니다.',
    'Retry shortly; reserved quotas remain protected.'
  ),
  E_DATASET_EXPIRED: makeErrorDef(
    'E_DATASET_EXPIRED',
    410,
    'Ephemeral dataset_ref handle has expired or was evicted from memory.',
    '일시 메모리 dataset_ref 핸들이 만료되었거나 해제되었습니다.',
    'Retry in 1 call using raw_data (+ optional calc_rules), or re-run sheetpress_ingest_normalize.'
  ),
  E_OUTPUT_TOO_LARGE: makeErrorDef(
    'E_OUTPUT_TOO_LARGE',
    413,
    'Rendered compact output exceeds the inline context byte cap.',
    '렌더링된 요약 응답이 인라인 컨텍스트 용량 상한을 초과했습니다.',
    'Use write_to_disk=true locally via npx -y @sheetpress/mcp --out-dir <dir>, or reduce rows per call.'
  ),
});

export class SheetPressError extends Error {
  constructor(code, override = {}) {
    const def = Object.hasOwn(ERROR_CODES, code)
      ? ERROR_CODES[code]
      : ERROR_CODES.E_INVALID_INPUT;
    const message = override.error || def.error;
    super(message);
    this.name = 'SheetPressError';
    this.code = def.code;
    this.httpStatus = override.httpStatus || def.httpStatus;
    this.error = message;
    this.error_ko = override.error_ko || def.error_ko;
    this.hint = override.hint || def.hint;
    if (override.details !== undefined) {
      this.details = override.details;
    }
  }

  toJSON() {
    const out = {
      ok: false,
      error_code: this.code,
      error: this.error,
      error_ko: this.error_ko,
      hint: this.hint,
    };
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}

export function toMcpErrorResult(err) {
  const spErr = err instanceof SheetPressError
    ? err
    : new SheetPressError('E_INVALID_INPUT', {
        error: err instanceof Error ? err.message : String(err),
      });
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(spErr.toJSON()),
      },
    ],
  };
}
