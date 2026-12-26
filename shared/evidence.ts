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

export interface ExpectedTextEvidence {
  /** 검증된 인용문에 근거해야 하는 자유 텍스트 값 */
  text: string;
  /** 인용문과 일치해야 하는 정보 토큰 최소 비율 (기본값 0.6) */
  minTokenOverlap?: number;
  /** 허용되는 최대 문자열 길이 (기본값 240) */
  maxLength?: number;
}

export interface EvidenceRequirements {
  /** 인용문에 모두 포함되어야 하는 기대 수치 목록 */
  numericValues?: ReadonlyArray<number | null | undefined>;
  /**
   * 필수 키워드 그룹 목록: 각 그룹마다 최소 1개의 키워드/구문이 검증된 인용문에 포함되어야 한다.
   */
  requiredKeywordGroups?: ReadonlyArray<ReadonlyArray<string>>;
  /**
   * 검증된 인용문에 근거해야 하는 자유 텍스트 목록 (길이 상한 + 구문 포함 또는 정보 토큰 겹침).
   */
  groundedTexts?: ReadonlyArray<string | ExpectedTextEvidence>;
}

export type EvidenceExpectation =
  | ReadonlyArray<number | null | undefined>
  | EvidenceRequirements;

export const DEFAULT_MIN_TEXT_TOKEN_OVERLAP = 0.6;
export const DEFAULT_MAX_GROUNDED_TEXT_LENGTH = 240;

const GROUNDING_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'and',
  'or',
  'is',
  'are',
  'be',
  'by',
  'as',
  'from',
  'per',
  'via',
  'that',
  'this',
  'up',
]);

const HANGUL_RE = /[\uac00-\ud7a3\u3131-\u318e]/;

function canonicalizeSingleToken(token: string): string {
  const stripped = token.replace(/^\$/, '').replace(/\.$/, '');
  return canonicalizeDecimals(stripped);
}

/**
 * 정규화된 인용문에 키워드 그룹 중 하나 이상의 신호가 포함되어 있는지 판정한다.
 * - 영문/ASCII 키워드는 단어 경계(공백 패딩)로 매칭하여 부분문자열 오탐(예: creole vs eol)을 방지한다.
 * - 한글이 포함된 키워드는 조사 결합을 허용하기 위해 부분문자열 매칭을 사용한다.
 */
export function containsKeywordSignal(
  normalizedQuote: string,
  keywords: ReadonlyArray<string>
): boolean {
  if (!normalizedQuote || keywords.length === 0) return false;
  const paddedQuote = ` ${normalizedQuote} `;
  for (const rawKw of keywords) {
    const kw = normalizeEvidenceText(rawKw);
    if (!kw) continue;
    if (HANGUL_RE.test(kw)) {
      if (normalizedQuote.includes(kw)) return true;
    } else if (paddedQuote.includes(` ${kw} `)) {
      return true;
    }
  }
  return false;
}

/**
 * 자유 텍스트(예: nativePricingTierQualifier, quotaSummary)가 검증된 인용문에 근거하는지 판정한다.
 * - 엄격한 길이 상한을 적용한다.
 * - 정규화 구문이 인용문에 직접 포함되거나, 정보 토큰(불용어 제외)의 일정 비율 이상이 인용문과 일치해야 한다.
 */
export function isTextGroundedInEvidence(
  normalizedQuote: string,
  candidateText: string,
  options?: { minTokenOverlap?: number; maxLength?: number }
): boolean {
  const trimmed = candidateText.trim();
  const maxLength = options?.maxLength ?? DEFAULT_MAX_GROUNDED_TEXT_LENGTH;
  const minTokenOverlap = options?.minTokenOverlap ?? DEFAULT_MIN_TEXT_TOKEN_OVERLAP;
  if (trimmed.length === 0 || trimmed.length > maxLength) return false;

  const normalizedCandidate = normalizeEvidenceText(trimmed);
  if (!normalizedCandidate || !normalizedQuote) return false;

  const canonQuote = canonicalizeDecimals(normalizedQuote);
  const canonCandidate = canonicalizeDecimals(normalizedCandidate);
  if (normalizedQuote.includes(normalizedCandidate) || canonQuote.includes(canonCandidate)) {
    return true;
  }

  const allCandidateTokens = canonCandidate.split(' ').filter(Boolean);
  if (allCandidateTokens.length === 0) return false;

  const informative = allCandidateTokens.filter(
    (t) => !GROUNDING_STOPWORDS.has(t) && (t.length >= 2 || /\d/.test(t) || HANGUL_RE.test(t))
  );
  const tokensToCheck = [...new Set(informative.length > 0 ? informative : allCandidateTokens)];

  const quoteTokens = canonQuote.split(' ').filter(Boolean);
  if (quoteTokens.length === 0) return false;
  const quoteTokenSet = new Set(quoteTokens);
  const canonicalQuoteTokenSet = new Set(quoteTokens.map(canonicalizeSingleToken));

  let matched = 0;
  for (const token of tokensToCheck) {
    const canonToken = canonicalizeSingleToken(token);
    if (quoteTokenSet.has(token) || canonicalQuoteTokenSet.has(canonToken)) {
      matched++;
      continue;
    }
    if (HANGUL_RE.test(token) && token.length >= 2) {
      if (quoteTokens.some((qt) => qt.includes(token) || (qt.length >= 2 && token.includes(qt)))) {
        matched++;
      }
    }
  }

  if (matched === 0) return false;
  return matched / tokensToCheck.length >= minTokenOverlap;
}

function containsExpectedValues(
  normalizedText: string,
  expectedValues: ReadonlyArray<number | null | undefined>
): boolean {
  const required = expectedValues.filter(
    (v): v is number => v !== null && v !== undefined
  );
  if (required.length === 0) return false;
  if (required.some((v) => !Number.isFinite(v))) return false;
  const extracted = extractNormalizedNumericValues(normalizedText);
  if (extracted.length === 0) return false;
  return required.every((expected) => {
    const tol = Math.max(1e-9, Math.abs(expected) * 1e-9);
    return extracted.some((candidate) => Math.abs(candidate - expected) <= tol);
  });
}

function satisfiesEvidenceRequirements(
  normalizedText: string,
  expected: EvidenceExpectation
): boolean {
  if (Array.isArray(expected)) {
    return containsExpectedValues(normalizedText, expected);
  }

  const req = expected as EvidenceRequirements;
  const requiredNumbers = (req.numericValues ?? []).filter(
    (v): v is number => v !== null && v !== undefined
  );
  const requiredKeywordGroups = (req.requiredKeywordGroups ?? []).filter(
    (group) => group.length > 0
  );
  const groundedTexts = (req.groundedTexts ?? []).map((item) =>
    typeof item === 'string' ? { text: item } : item
  );

  if (
    requiredNumbers.length === 0 &&
    requiredKeywordGroups.length === 0 &&
    groundedTexts.length === 0
  ) {
    return false;
  }

  if (requiredNumbers.length > 0 && !containsExpectedValues(normalizedText, requiredNumbers)) {
    return false;
  }

  for (const group of requiredKeywordGroups) {
    if (!containsKeywordSignal(normalizedText, group)) {
      return false;
    }
  }

  for (const item of groundedTexts) {
    if (
      !isTextGroundedInEvidence(normalizedText, item.text, {
        minTokenOverlap: item.minTokenOverlap,
        maxLength: item.maxLength,
      })
    ) {
      return false;
    }
  }

  return true;
}

export type EvidenceQuoteVerifier = (
  quote: string | null,
  expected?: EvidenceExpectation
) => boolean;

/**
 * 원문을 배치당 한 번만 정규화하여 다수의 인용문을 검증하는 verifier를 생성한다.
 * - 최소 정규화 길이(12자)와 최소 고유 토큰(3개)을 강제한다.
 * - expected가 주어지면 모든 기대 수치·필수 키워드 그룹·자유 텍스트 근거가 검증된 인용 구간 안에 포함되어야 한다.
 *   (비어 있는 기대 배열/요구 객체는 무조건 통과시키지 않고 false를 반환한다.)
 * - 전체 인용이 안 맞으면 5단어 연속 구간(shingle)으로 재확인하되,
 *   인용문 내 숫자 토큰이 매칭 구간 인접 범위에 있고 expected 요구 조건이 매칭된 shingle에 포함되어야 한다.
 */
export function createEvidenceQuoteVerifier(sourceText: string): EvidenceQuoteVerifier {
  const haystack = normalizeEvidenceText(sourceText);
  const canonHaystack = canonicalizeDecimals(haystack);

  return (quote, expected) => {
    if (!quote || !haystack) return false;
    const needle = normalizeEvidenceText(quote);
    if (needle.length < MIN_EVIDENCE_QUOTE_LENGTH) return false;

    const needleWords = needle.split(' ').filter(Boolean);
    if (new Set(needleWords).size < MIN_EVIDENCE_DISTINCT_TOKENS) return false;

    if (expected !== undefined && !satisfiesEvidenceRequirements(needle, expected)) {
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
    if (expected === undefined) return true;
    return satisfiesEvidenceRequirements(matchedShingles.join(' '), expected);
  };
}

/**
 * 인용문이 원문에 실제로 있는지 검증한다.
 */
export function verifyEvidenceQuote(
  sourceText: string,
  quote: string | null,
  expected?: EvidenceExpectation
): boolean {
  return createEvidenceQuoteVerifier(sourceText)(quote, expected);
}
