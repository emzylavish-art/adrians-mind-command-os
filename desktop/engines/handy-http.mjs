export const HANDY_MAX_AUDIO_BYTES = 4_000_000;

function tooLargeError() {
  const error = new Error("Handy audio request exceeded the maximum allowed size.");
  error.statusCode = 413;
  return error;
}

/**
 * Read a local dictation request without ever buffering more than the accepted
 * audio limit. Content-Length is only an early rejection; streamed bytes remain
 * authoritative because clients may omit or under-report the header.
 */
export async function readBoundedAudioBody(request, maxBytes = HANDY_MAX_AUDIO_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 32) {
    throw new RangeError("maxBytes must be an integer of at least 32 bytes.");
  }
  const declared = Number(request.headers?.["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.resume?.();
    throw tooLargeError();
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > maxBytes) {
      request.resume?.();
      throw tooLargeError();
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}
