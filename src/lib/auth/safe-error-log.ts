const MAX_MESSAGE_LENGTH = 240;

function redactMessage(value: string): string {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted-private-key]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted-token]')
    .replace(/https?:\/\/[^\s?#]+\?[^\s#]*/gi, '[redacted-url]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\b((?:access|refresh|id|session|client|api|auth|csrf)[_-]?(?:token|secret|password|key|cookie)|password|token|secret|api[_-]?key)\s*[:=]\s*("[^"]*"|'[^']*'|[^,\s;]+)/gi, '$1=[redacted]')
    .replace(/\b(set-cookie|cookie|authorization)\s*[:=]\s*[^\r\n]*/gi, '$1=[redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16}|ya29\.[0-9A-Za-z_-]{20,})\b/g, '[redacted-secret]')
    // Strip control characters before they reach a log sink: they are never
    // part of an honest error message and can corrupt terminal/log output.
    // eslint-disable-next-line no-control-regex -- deliberate control-char strip
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
}

export function safeAuthErrorDetails(error: unknown, requestId?: string | null) {
  const record = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown; name?: unknown } : null;
  const code = typeof record?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(record.code)
    ? record.code
    : 'AUTH_HANDLER_FAILURE';
  const rawName = error instanceof Error ? error.name : typeof record?.name === 'string' ? record.name : 'UnknownError';
  const errorName = /^[A-Za-z][A-Za-z0-9_.-]{0,60}$/.test(rawName) ? rawName : 'UnknownError';
  const rawMessage = error instanceof Error ? error.message : typeof record?.message === 'string' ? record.message : typeof error === 'string' ? error : 'Non-error value thrown';
  const safeRequestId = typeof requestId === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(requestId) ? requestId : undefined;
  return { code, errorName, message: redactMessage(rawMessage), ...(safeRequestId ? { requestId: safeRequestId } : {}) };
}
