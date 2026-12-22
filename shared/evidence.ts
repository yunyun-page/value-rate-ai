/**
 * HTML 엔티티·공백·천단위 콤마·문장부호 차이를 흡수하는 인용문 정규화 유틸리티.
 */
export function normalizeEvidenceText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[“”"'`]/g, '')
    .replace(/[^\p{L}\p{N}.$]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const MIN_EVIDENCE_QUOTE_LENGTH = 12;
export const MIN_EVIDENCE_DISTINCT_TOKENS = 3;

const SHINGLE_NUMERIC_PROXIMITY_CHARS = 240;

function extractNumericTokens(normalizedText: string): string[] {
  const matches = normalizedText.match(/\d+(?:\.\d+)?|\.\d+/g);
  if (!matches) return [];
  return matches
    .map((m) => {
      const n = Number(m);
      return Number.isFinite(n) ? String(n) : null;
    })
    .filter((v): v is string => v !== null);
}

function canonicalizeDecimals(normalizedText: string): string {
  return normalizedText.replace(/(\d+)\.(\d+)/g, (_m, intPart: string, fracPart: string) => {
    const trimmed = fracPart.replace(/0+$/, '');
    return trimmed.length > 0 ? `${intPart}.${trimmed}` : intPart;
  });
}

function extractNormalizedNumericValues(normalizedText: string): number[] {
  const values: number[] = [];
  for (const token of normalizedText.split(' ')) {
    if (!token) continue;
    const match = token.match(/^\$?(\d+(?:\.\d+)?|\.\d+)(k|m|usd|x)?\.?$/);
    if (!match) continue;
    const base = Number(match[1]);
    if (!Number.isFinite(base)) continue;
    const suffix = match[2];
    if (suffix === 'k') {
      values.push(base * 1_000, base * 1_024);
    } else if (suffix === 'm') {
      values.push(base * 1_000_000, base * 1_048_576);
    } else {
      values.push(base);
    }
  }
  return values;
}

function containsExpectedValues(
  normalizedText: string,
  expectedValues: ReadonlyArray<number | null | undefined>
): boolean {
  const required = expectedValues.filter(
    (v): v is number => v !== null && v !== undefined
  );
  if (required.length === 0) return true;
  if (required.some((v) => !Number.isFinite(v))) return false;
  const extracted = extractNormalizedNumericValues(normalizedText);
  if (extracted.length === 0) return false;
  return required.every((expected) => {
    const tol = Math.max(1e-9, Math.abs(expected) * 1e-9);
    return extracted.some((candidate) => Math.abs(candidate - expected) <= tol);
  });
}

export type EvidenceQuoteVerifier = (
  quote: string | null,
  expectedValues?: ReadonlyArray<number | null | undefined>
) => boolean;

/**
 * 원문을 배치당 한 번만 정규화하여 다수의 인용문을 검증하는 verifier를 생성한다.
 * - 최소 정규화 길이(12자)와 최소 고유 토큰(3개)을 강제한다.
 * - expectedValues가 주어지면 모든 추출 수치가 검증된 인용 구간 안에 포함되어야 한다.
 * - 전체 인용이 안 맞으면 5단어 연속 구간(shingle)으로 재확인하되,
 *   인용문 내 숫자 토큰이 매칭 구간 인접 범위에 있고 expectedValues가 매칭된 shingle에 포함되어야 한다.
 */
export function createEvidenceQuoteVerifier(sourceText: string): EvidenceQuoteVerifier {
  const haystack = normalizeEvidenceText(sourceText);
  const canonHaystack = canonicalizeDecimals(haystack);

  return (quote, expectedValues) => {
    if (!quote || !haystack) return false;
    const needle = normalizeEvidenceText(quote);
    if (needle.length < MIN_EVIDENCE_QUOTE_LENGTH) return false;

    const needleWords = needle.split(' ').filter(Boolean);
    if (new Set(needleWords).size < MIN_EVIDENCE_DISTINCT_TOKENS) return false;

    if (expectedValues && !containsExpectedValues(needle, expectedValues)) {
      return false;
    }

    const canonNeedle = canonicalizeDecimals(needle);
    if (haystack.includes(needle) || canonHaystack.includes(canonNeedle)) {
      return true;
    }

    const words = canonNeedle.split(' ').filter(Boolean);
    if (words.length < 5) return false;

    const windowCount = Math.min(5, words.length - 4);
    const quoteNums = extractNumericTokens(canonNeedle);
    const matchedShingles: string[] = [];

    for (let i = 0; i < windowCount; i++) {
      const shingle = words.slice(i, i + 5).join(' ');
      let searchFrom = 0;
      let matchedWithNumbers = false;
      while (searchFrom <= canonHaystack.length - shingle.length) {
        const matchIdx = canonHaystack.indexOf(shingle, searchFrom);
        if (matchIdx === -1) break;
        if (quoteNums.length === 0) {
          matchedWithNumbers = true;
          break;
        }
        const windowStart = Math.max(0, matchIdx - SHINGLE_NUMERIC_PROXIMITY_CHARS);
        const windowEnd = Math.min(
          canonHaystack.length,
          matchIdx + shingle.length + SHINGLE_NUMERIC_PROXIMITY_CHARS
        );
        const nearbyNums = new Set(
          extractNumericTokens(canonHaystack.slice(windowStart, windowEnd))
        );
        if (quoteNums.every((t) => nearbyNums.has(t))) {
          matchedWithNumbers = true;
          break;
        }
        searchFrom = matchIdx + 1;
      }
      if (matchedWithNumbers) {
        matchedShingles.push(shingle);
      }
    }

    if (matchedShingles.length === 0) return false;
    if (!expectedValues) return true;
    return containsExpectedValues(matchedShingles.join(' '), expectedValues);
  };
}

/**
 * 인용문이 원문에 실제로 있는지 검증한다.
 */
export function verifyEvidenceQuote(
  sourceText: string,
  quote: string | null,
  expectedValues?: ReadonlyArray<number | null | undefined>
): boolean {
  return createEvidenceQuoteVerifier(sourceText)(quote, expectedValues);
}
