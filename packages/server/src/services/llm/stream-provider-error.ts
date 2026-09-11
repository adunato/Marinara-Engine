export const STREAM_PROVIDER_ERROR_KIND = "stream_terminated_error" as const;

export interface StreamProviderErrorDiagnostic {
  kind: typeof STREAM_PROVIDER_ERROR_KIND;
  status?: number;
  code?: string;
  message?: string;
  requestId?: string;
  retryAfter?: string;
}

const MAX_CODE_LENGTH = 128;
const MAX_MESSAGE_LENGTH = 1_024;
const MAX_REQUEST_ID_LENGTH = 256;
const MAX_RETRY_AFTER_LENGTH = 128;

function sanitizeScalar(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return undefined;
  return Array.from(normalized).slice(0, maxLength).join("") || undefined;
}

function boundedStatus(value: unknown): number | undefined {
  const status =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{3}$/u.test(value.trim())
        ? Number(value.trim())
        : undefined;
  if (status === undefined || !Number.isInteger(status) || status < 100 || status > 599) return undefined;
  return status;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function hasErrorFinishReason(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((choice) => {
    const record = asRecord(choice);
    return typeof record?.finish_reason === "string" && record.finish_reason.trim().toLowerCase() === "error";
  });
}

function errorCandidates(payload: Record<string, unknown>): Record<string, unknown>[] {
  const candidates: Record<string, unknown>[] = [];
  const addError = (value: unknown) => {
    const record = asRecord(value);
    if (record) candidates.push(record);
    else if (typeof value === "string") candidates.push({ message: value });
  };

  addError(payload.error);
  addError(asRecord(payload.event)?.error);
  addError(asRecord(payload.data)?.error);
  addError(asRecord(payload.response)?.error);
  return candidates;
}

function firstDefined(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined && value !== null);
}

function firstErrorField(candidates: Record<string, unknown>[], ...names: string[]): unknown {
  return firstDefined(...candidates.flatMap((candidate) => names.map((name) => candidate[name])));
}

/**
 * Extract the safe diagnostic subset from an OpenAI-compatible stream event.
 * Only explicitly known payload fields and X-Request-ID / Retry-After headers
 * are considered; provider-specific payload members are intentionally dropped.
 */
export function extractStreamProviderErrorDiagnostic(
  payload: Record<string, unknown>,
  headers?: Headers,
): StreamProviderErrorDiagnostic | null {
  const candidates = errorCandidates(payload);
  if (candidates.length === 0 && !hasErrorFinishReason(payload.choices)) return null;

  const requestIdHeader = headers?.get("X-Request-ID");
  const retryAfterHeader = headers?.get("Retry-After");
  const diagnostic: StreamProviderErrorDiagnostic = { kind: STREAM_PROVIDER_ERROR_KIND };

  const status = boundedStatus(firstErrorField(candidates, "status", "status_code", "http_status"));
  if (status !== undefined) diagnostic.status = status;

  const code = sanitizeScalar(firstErrorField(candidates, "code", "type"), MAX_CODE_LENGTH);
  if (code) diagnostic.code = code;

  const message = sanitizeScalar(
    firstDefined(firstErrorField(candidates, "message"), payload.message),
    MAX_MESSAGE_LENGTH,
  );
  if (message) diagnostic.message = message;

  const requestId = sanitizeScalar(
    firstDefined(
      firstErrorField(candidates, "request_id", "requestId"),
      payload.request_id,
      payload.requestId,
      requestIdHeader,
    ),
    MAX_REQUEST_ID_LENGTH,
  );
  if (requestId) diagnostic.requestId = requestId;

  const retryAfter = sanitizeScalar(
    firstDefined(
      firstErrorField(candidates, "retry_after", "retryAfter"),
      payload.retry_after,
      payload.retryAfter,
      retryAfterHeader,
    ),
    MAX_RETRY_AFTER_LENGTH,
  );
  if (retryAfter) diagnostic.retryAfter = retryAfter;

  return diagnostic;
}

export class StreamProviderError extends Error {
  readonly diagnostic: StreamProviderErrorDiagnostic;

  constructor(diagnostic: StreamProviderErrorDiagnostic) {
    super(diagnostic.message ?? "LLM provider stream terminated with an error");
    this.name = "StreamProviderError";
    this.diagnostic = diagnostic;
  }
}

export function isStreamProviderError(error: unknown): error is StreamProviderError {
  return error instanceof StreamProviderError;
}
