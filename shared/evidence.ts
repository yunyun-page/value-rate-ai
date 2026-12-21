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

const SHINGLE_NUMERIC_PROXIMITY_CHARS = 240;

/**
 * 인용문이 원문에 실제로 있는지 검증한다.
 * - expectedNumbers가 전달되면 모든 기대 숫자가 인용문과 원문(매칭 구간 인접 범위)에 존재해야 한다.
 * - 전체 인용이 안 맞으면 앞부분 5단어 연속 구간(shingle)으로 재확인하되,
 *   인용문 내 모든 숫자 토큰이 매칭된 원문 구간 주변에 실제로 존재해야만 통과시킨다.
 */
export function verifyEvidenceQuote(
  sourceText: string,
  quote: string | null,
  expectedNumbers?: ReadonlyArray<number | null | undefined>
): boolean {
  if (!quote) return false;
  const haystack = normalizeEvidenceText(sourceText);
  const needle = normalizeEvidenceText(quote);
  if (!needle) return false;

  const requiredNums = (expectedNumbers ?? [])
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
    .map((n) => String(n));
  const quoteNums = extractNumericTokens(needle);
  const quoteNumSet = new Set(quoteNums);
  for (const req of requiredNums) {
    if (!quoteNumSet.has(req)) return false;
  }

  const canonHaystack = canonicalizeDecimals(haystack);
  const canonNeedle = canonicalizeDecimals(needle);
  if (haystack.includes(needle) || canonHaystack.includes(canonNeedle)) return true;

  const words = canonNeedle.split(' ').filter(Boolean);
  if (words.length < 5) return false;

  const windowCount = Math.min(5, words.length - 4);
  const numericTokensToVerify = new Set([...quoteNums, ...requiredNums]);

  for (let i = 0; i < windowCount; i++) {
    const shingle = words.slice(i, i + 5).join(' ');
    let searchFrom = 0;
    while (searchFrom <= canonHaystack.length - shingle.length) {
      const matchIdx = canonHaystack.indexOf(shingle, searchFrom);
      if (matchIdx === -1) break;
      if (numericTokensToVerify.size === 0) return true;
      const windowStart = Math.max(0, matchIdx - SHINGLE_NUMERIC_PROXIMITY_CHARS);
      const windowEnd = Math.min(
        canonHaystack.length,
        matchIdx + shingle.length + SHINGLE_NUMERIC_PROXIMITY_CHARS
      );
      const nearbyNums = new Set(extractNumericTokens(canonHaystack.slice(windowStart, windowEnd)));
      let allFound = true;
      for (const num of numericTokensToVerify) {
        if (!nearbyNums.has(num)) {
          allFound = false;
          break;
        }
      }
      if (allFound) return true;
      searchFrom = matchIdx + 1;
    }
  }
  return false;
}
