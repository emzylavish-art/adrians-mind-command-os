const MAX_MESSAGE_LENGTH = 240;

function redactMessage(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted-token]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/([?&](?:access_token|refresh_token|token|code|password|secret|api_key|client_secret)=)[^&#\s]*/gi, '$1[redacted]')
    .replace(/\b(password|token|secret|api[_-]?key|authorization|cookie)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s?#]+\?[^\s#]*/gi, '[redacted-url]')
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
