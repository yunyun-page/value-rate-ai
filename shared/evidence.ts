/**
 * LLM 근거 인용(evidenceQuote) 검증 공용 유틸.
 * HTML 엔티티·유니코드·천 단위 콤마·구두점 차이를 정규화로 흡수해
 * 정상 인용의 오탐 폐기를 막고, 날조 인용은 걸러낸다.
 */
export function normalizeEvidenceText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&[a-z][a-z0-9]+;/g, ' ')
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/[^a-z0-9$%.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const MIN_EVIDENCE_QUOTE_LENGTH = 12;
export const MIN_EVIDENCE_DISTINCT_TOKENS = 3;

function extractNormalizedNumericValues(normalizedText: string): number[] {
  const values: number[] = [];
  for (const token of normalizedText.split(' ')) {
    if (!token) continue;
    const match = token.match(/^\$?(\d+(?:\.\d+)?|\.\d+)(k|m|usd)?\.?$/);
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

/**
 * 인용문이 원문에 실제로 있는지 검증한다.
 * 최소 정규화 길이(12자)와 최소 고유 토큰(3개)을 강제하며,
 * expectedValues가 주어지면 모든 추출 수치가 검증된 인용 구간 안에 포함되어야 한다.
 * 전체 인용이 안 맞으면 5단어 연속 구간(shingle)으로 재확인한다.
 */
export function verifyEvidenceQuote(
  sourceText: string,
  quote: string | null,
  expectedValues?: ReadonlyArray<number | null | undefined>
): boolean {
  if (!quote) return false;
  const haystack = normalizeEvidenceText(sourceText);
  const needle = normalizeEvidenceText(quote);
  if (!needle || needle.length < MIN_EVIDENCE_QUOTE_LENGTH) return false;
  const words = needle.split(' ').filter(Boolean);
  if (new Set(words).size < MIN_EVIDENCE_DISTINCT_TOKENS) return false;

  if (haystack.includes(needle)) {
    return expectedValues ? containsExpectedValues(needle, expectedValues) : true;
  }

  if (words.length < 5) return false;
  const maxWindows = Math.min(50, words.length - 4);
  const matchedShingles: string[] = [];
  for (let i = 0; i < maxWindows; i++) {
    const shingle = words.slice(i, i + 5).join(' ');
    if (haystack.includes(shingle)) {
      matchedShingles.push(shingle);
    }
  }
  if (matchedShingles.length === 0) return false;
  if (!expectedValues) return true;
  return containsExpectedValues(matchedShingles.join(' '), expectedValues);
}
