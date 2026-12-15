/**
 * Exact ASCII control-character predicates and sanitizers using character codes
 * (avoids control-character regexes and keeps sanitization behavior consistent).
 */

export function isAsciiControl(code: number, options?: { keepWhitespace?: boolean; includeSpace?: boolean; includeDel?: boolean }): boolean {
  const includeDel = options?.includeDel ?? true;
  if (includeDel && code === 0x7f) return true;
  if (options?.keepWhitespace) {
    return code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f);
  }
  return code <= (options?.includeSpace ? 0x20 : 0x1f);
}

export function hasControlChar(
  value: string,
  options?: { keepWhitespace?: boolean; includeSpace?: boolean; includeDel?: boolean },
): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (isAsciiControl(value.charCodeAt(i), options)) return true;
  }
  return false;
}

export function replaceControlChars(
  value: string,
  replacement: string,
  options?: { keepWhitespace?: boolean; includeDel?: boolean },
): string {
  let out = "";
  let changed = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (isAsciiControl(code, options)) {
      out += replacement;
      changed = true;
    } else {
      out += value[i];
    }
  }
  return changed ? out : value;
}
