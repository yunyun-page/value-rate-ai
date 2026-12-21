/**
 * Shared linear-time HTML sanitizer and bounded HTTP response text reader.
 *
 * Used by server-side ingestion scripts (`scripts/sync.ts`, `scripts/audit.ts`)
 * to prevent quadratic regex backtracking (ReDoS) and unbounded memory growth
 * when fetching external provider documentation pages.
 */

export const DEFAULT_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MiB

const IGNORED_BLOCK_TAGS = ['script', 'style', 'noscript'] as const;

function isWhitespaceCode(code: number): boolean {
  if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return true;
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function matchesAsciiIgnoreCase(str: string, offset: number, lowerTarget: string): boolean {
  if (offset + lowerTarget.length > str.length) return false;
  for (let j = 0; j < lowerTarget.length; j++) {
    let code = str.charCodeAt(offset + j);
    if (code >= 0x41 && code <= 0x5a) code += 0x20;
    if (code !== lowerTarget.charCodeAt(j)) return false;
  }
  return true;
}

function isTagNameBoundary(str: string, index: number): boolean {
  if (index >= str.length) return true;
  const code = str.charCodeAt(index);
  return code === 0x3e /* '>' */ || code === 0x2f /* '/' */ || isWhitespaceCode(code);
}

function matchIgnoredBlockOpen(html: string, ltIndex: number): (typeof IGNORED_BLOCK_TAGS)[number] | null {
  for (const tag of IGNORED_BLOCK_TAGS) {
    if (
      matchesAsciiIgnoreCase(html, ltIndex + 1, tag) &&
      isTagNameBoundary(html, ltIndex + 1 + tag.length)
    ) {
      return tag;
    }
  }
  return null;
}

function findIgnoredBlockCloseEnd(html: string, fromIndex: number, tag: string): number {
  let pos = html.indexOf('<', fromIndex);
  while (pos !== -1) {
    if (
      pos + 2 + tag.length < html.length &&
      html.charCodeAt(pos + 1) === 0x2f /* '/' */ &&
      matchesAsciiIgnoreCase(html, pos + 2, tag)
    ) {
      let k = pos + 2 + tag.length;
      while (k < html.length && isWhitespaceCode(html.charCodeAt(k))) {
        k++;
      }
      if (k < html.length && html.charCodeAt(k) === 0x3e /* '>' */) {
        return k + 1;
      }
      pos = html.indexOf('<', k);
      continue;
    }
    pos = html.indexOf('<', pos + 1);
  }
  return -1;
}

/**
 * Converts HTML into normalized plain text in O(N) time without backtracking regexes.
 *
 * - Skips `<script>`, `<style>`, and `<noscript>` blocks (handling unclosed blocks in one scan).
 * - Strips remaining `<...>` tags without nested quantifiers.
 * - Decodes `&nbsp;` to space, collapses whitespace, trims edges, and caps output at `maxLen`.
 */
export function normalizeHtmlToText(html: string, maxLen = 60000): string {
  if (maxLen <= 0 || html.length === 0) return '';

  const n = html.length;
  const chunks: string[] = [];
  let outLen = 0;
  let pendingSpace = false;
  let noMoreGt = false;
  let i = 0;

  while (i < n && outLen < maxLen) {
    const code = html.charCodeAt(i);

    if (isWhitespaceCode(code)) {
      if (outLen > 0) pendingSpace = true;
      i++;
      continue;
    }

    if (code === 0x3c /* '<' */) {
      const blockTag = matchIgnoredBlockOpen(html, i);
      if (blockTag !== null) {
        if (outLen > 0) pendingSpace = true;
        const closeEnd = findIgnoredBlockCloseEnd(html, i + 1 + blockTag.length, blockTag);
        if (closeEnd === -1) {
          break;
        }
        i = closeEnd;
        continue;
      }

      if (!noMoreGt) {
        const gt = html.indexOf('>', i + 1);
        if (gt === -1) {
          noMoreGt = true;
        } else if (gt > i + 1) {
          if (outLen > 0) pendingSpace = true;
          i = gt + 1;
          continue;
        }
      }
    }

    if (code === 0x26 /* '&' */ && html.startsWith('&nbsp;', i)) {
      if (outLen > 0) pendingSpace = true;
      i += 6;
      continue;
    }

    if (pendingSpace) {
      chunks.push(' ');
      outLen++;
      pendingSpace = false;
      if (outLen >= maxLen) break;
    }

    const runStart = i;
    i++;
    const maxRunEnd = Math.min(n, runStart + (maxLen - outLen));
    while (i < maxRunEnd) {
      const c = html.charCodeAt(i);
      if (c === 0x3c || c === 0x26 || isWhitespaceCode(c)) break;
      i++;
    }
    chunks.push(html.slice(runStart, i));
    outLen += i - runStart;
  }

  return chunks.join('');
}

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    typeof signal.reason === 'string' ? signal.reason : 'The operation was aborted.',
    'AbortError'
  );
}

/**
 * Reads a Fetch `Response` body as UTF-8 text while enforcing a hard byte limit
 * and respecting an optional `AbortSignal` throughout the entire body read.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes = DEFAULT_MAX_HTML_BYTES,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
  if (maxBytes <= 0) {
    if (response.body) {
      await response.body.cancel().catch(() => {});
    }
    return '';
  }

  if (!response.body) {
    const raw = await response.text();
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    const buf = Buffer.from(raw, 'utf8');
    if (buf.byteLength <= maxBytes) return raw;
    return new TextDecoder('utf-8').decode(buf.subarray(0, maxBytes));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const parts: string[] = [];
  let bytesRead = 0;

  let onAbort: (() => void) | null = null;
  let abortPromise: Promise<never> | null = null;

  if (signal) {
    abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        const err = createAbortError(signal);
        reject(err);
        reader.cancel(err).catch(() => {});
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    abortPromise.catch(() => {});
  }

  try {
    while (bytesRead < maxBytes) {
      const readResult = abortPromise
        ? await Promise.race([reader.read(), abortPromise])
        : await reader.read();

      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      if (readResult.done) break;
      const chunk = readResult.value;
      if (!chunk || chunk.byteLength === 0) continue;

      if (bytesRead + chunk.byteLength <= maxBytes) {
        parts.push(decoder.decode(chunk, { stream: true }));
        bytesRead += chunk.byteLength;
      } else {
        const remaining = maxBytes - bytesRead;
        if (remaining > 0) {
          parts.push(decoder.decode(chunk.subarray(0, remaining), { stream: true }));
        }
        bytesRead = maxBytes;
        await reader.cancel().catch(() => {});
        break;
      }
    }

    const tail = decoder.decode();
    if (tail) parts.push(tail);
    return parts.join('');
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
    reader.releaseLock();
  }
}
