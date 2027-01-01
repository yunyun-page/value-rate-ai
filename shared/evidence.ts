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

export type EvidenceQuoteFailureCode =
  | 'empty_source'
  | 'empty_quote'
  | 'quote_too_short'
  | 'too_few_distinct_tokens'
  | 'requirements_empty'
  | 'missing_numeric_values'
  | 'missing_keyword_group'
  | 'ungrounded_text'
  | 'quote_not_in_source'
  | 'shingle_no_match'
  | 'shingle_missing_requirements';

export interface EvidenceQuoteCheckResult {
  ok: boolean;
  code: EvidenceQuoteFailureCode | 'ok';
  /** 실패 원인 진단용 요약 (예: 누락 수치 목록, 인용 길이) */
  detail?: string;
}

export type DetailedEvidenceQuoteVerifier = (
  quote: string | null,
  expected?: EvidenceExpectation
) => EvidenceQuoteCheckResult;

/** 실패 사유 코드를 로그용 한 줄 문자열로 포맷한다. 예: `missing_numeric_values(missing=20,200)` */
export function formatEvidenceQuoteFailure(result: EvidenceQuoteCheckResult): string {
  if (result.ok) return 'ok';
  return result.detail ? `${result.code}(${result.detail})` : result.code;
}

/** 원문 텍스트의 진단 지표(길이·가격 토큰 수·첫 `$` 위치)를 로그용으로 요약한다. */
export function summarizeEvidenceSource(text: string): string {
  const dollars = text.match(/\$/g)?.length ?? 0;
  return `src_chars=${text.length};src_dollars=${dollars};first_dollar=${text.indexOf('$')}`;
}

/** 항목별 실패 코드 목록을 로그용으로 요약한다. 예: `plan-a=missing_numeric_values(missing=20) | +2` */
export function formatEvidenceFailureList(failures: readonly string[], max = 4): string {
  if (failures.length === 0) return 'none';
  const shown = failures.slice(0, max);
  const hidden = failures.length - shown.length;
  return `${shown.join(' | ')}${hidden > 0 ? ` | +${hidden}` : ''}`;
}

/**
 * 자유 텍스트 grounding 검증 버전:
 * - v1: 정규화 구문 직접 포함 또는 정보 토큰 60% 겹침
 * - v2: v1 + 복합어 분리(하이픈/구분자)·수치 토큰 정규화·단수/복수 어형 비교로 겹침 판정 완화
 */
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
  // 기능어·대명사·조동사·일반 동사만 추가한다.
  // 부정어·결여어(no, not, never, without, out), 수량·한도어(all, any, only, each, every, more, most, less, maximum, minimum, total, under, above, below),
  // 순서어(first, last), 수치 단위는 의미가 바뀌지 않도록 불용어에 넣지 않는다.
  'if',
  'then',
  'than',
  'but',
  'can',
  'will',
  'may',
  'also',
  'into',
  'about',
  'after',
  'before',
  'between',
  'through',
  'during',
  'within',
  'upon',
  'your',
  'you',
  'their',
  'they',
  'its',
  'it',
  'our',
  'we',
  'us',
  'there',
  'here',
  'which',
  'who',
  'how',
  'when',
  'where',
  'while',
  'such',
  'other',
  'has',
  'have',
  'had',
  'do',
  'does',
  'so',
  'too',
  'very',
  'get',
  'gets',
  'got',
  'use',
  'used',
  'uses',
  'using',
  'include',
  'includes',
  'included',
  'including',
  'make',
  'made',
  'give',
  'gives',
  'take',
  'takes',
  'see',
  'set',
  'sets',
  'go',
  'goes',
  'need',
  'needs',
  'want',
  'wants',
  'still',
  'even',
  'now',
  'yet',
  'just',
  'like',
  'well',
  'way',
  'approximately',
  'approx',
  'roughly',
]);

const HANGUL_RE = /[\uac00-\ud7a3\u3131-\u318e]/;

function canonicalizeSingleToken(token: string): string {
  const stripped = token.replace(/^\$/, '').replace(/\.$/, '');
  return canonicalizeDecimals(stripped);
}

/** 복합어(하이픈·슬래시·구분점 결합)를 분리해 확장 토큰을 얻는다. 예: "fast-requests" → ["fast-requests","fast","requests"] */
function expandCompoundToken(token: string): string[] {
  const variants = new Set<string>([token]);
  if (/[\/\-·]/.test(token)) {
    const parts = token.split(/[\/\-·]+/).filter(Boolean);
    for (const part of parts) variants.add(part);
  }
  // 숫자+단위 결합 토큰 분리: "15gb" → "15", "gb" (원문 표기 "15 GB"와 요약 표기 "15GB" 흡수)
  const digitUnit = token.match(/^(\$?\d+(?:\.\d+)?)([a-z]{1,6})$/);
  if (digitUnit) {
    variants.add(digitUnit[1]);
    variants.add(digitUnit[2]);
  }
  return [...variants];
}

/**
 * 단수/복수 어형 차이를 흡수하기 위한 비교 키. 양쪽 모두에 적용되므로 한쪽만의 어형 손실은 없다.
 * - 어미 `-es`를 통째로 떼지 않는다: `notes → not`처럼 어간이 다른 단어(부정어)로 붕괴되는 것을 막기 위해 접미 `-s`만 제거한다.
 */
function loosenToken(token: string): string {
  if (token.endsWith("'s")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 2 && token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us') && !token.endsWith('is')) return token.slice(0, -1);
  return token;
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
 * - 복합어 분리(하이픈/슬래시/구분점)·숫자+단위 결합·단수/복수 어형 차이는 흡수하되,
 *   부정어·수량어·핵심 수치 토큰은 제외하지 않아 의미 왜곡(예: "no rollover")을 막는다.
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

  // 인용문 쪽도 복합어를 분리해 확장하고 단수/복수 어형을 정규화한 비교 집합을 만든다.
  const expandedQuoteTokens = quoteTokens.flatMap(expandCompoundToken);
  const quoteTokenSet = new Set(expandedQuoteTokens);
  const canonicalQuoteTokenSet = new Set(
    expandedQuoteTokens.map((t) => loosenToken(canonicalizeSingleToken(t)))
  );

  let matched = 0;
  for (const token of tokensToCheck) {
    const candidateVariants = expandCompoundToken(token).map((t) =>
      loosenToken(canonicalizeSingleToken(t))
    );
    if (candidateVariants.some((v) => quoteTokenSet.has(v) || canonicalQuoteTokenSet.has(v))) {
      matched++;
      continue;
    }
    // 한글 토큰은 조사 결합을 흡수하기 위해 기존과 동일하게 subword 포함 관계를 허용한다.
    if (HANGUL_RE.test(token) && token.length >= 2) {
      if (
        expandedQuoteTokens.some(
          (qt) => qt.includes(token) || (qt.length >= 2 && token.includes(qt))
        )
      ) {
        matched++;
      }
    }
  }

  if (matched === 0) return false;
  return matched / tokensToCheck.length >= minTokenOverlap;
}

function evaluateEvidenceRequirements(
  normalizedText: string,
  expected: EvidenceExpectation
): EvidenceQuoteCheckResult {
  if (Array.isArray(expected)) {
    const required = expected.filter(
      (v): v is number => v !== null && v !== undefined
    );
    if (required.length === 0) return { ok: false, code: 'requirements_empty' };
    if (required.some((v) => !Number.isFinite(v))) {
      return { ok: false, code: 'requirements_empty', detail: 'non_finite_expected' };
    }
    const extracted = extractNormalizedNumericValues(normalizedText);
    const missing = required.filter((expectedValue) => {
      const tol = Math.max(1e-9, Math.abs(expectedValue) * 1e-9);
      return !extracted.some((candidate) => Math.abs(candidate - expectedValue) <= tol);
    });
    if (missing.length > 0) {
      return { ok: false, code: 'missing_numeric_values', detail: `missing=${missing.join(',')}` };
    }
    return { ok: true, code: 'ok' };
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
    return { ok: false, code: 'requirements_empty' };
  }

  if (requiredNumbers.length > 0) {
    const numericResult = evaluateEvidenceRequirements(normalizedText, requiredNumbers);
    if (!numericResult.ok) return numericResult;
  }

  for (let i = 0; i < requiredKeywordGroups.length; i++) {
    if (!containsKeywordSignal(normalizedText, requiredKeywordGroups[i])) {
      return { ok: false, code: 'missing_keyword_group', detail: `group=${i}` };
    }
  }

  for (let i = 0; i < groundedTexts.length; i++) {
    const item = groundedTexts[i];
    if (
      !isTextGroundedInEvidence(normalizedText, item.text, {
        minTokenOverlap: item.minTokenOverlap,
        maxLength: item.maxLength,
      })
    ) {
      return {
        ok: false,
        code: 'ungrounded_text',
        detail: `text=${i};len=${item.text.trim().length};max=${item.maxLength ?? DEFAULT_MAX_GROUNDED_TEXT_LENGTH}`,
      };
    }
  }

  return { ok: true, code: 'ok' };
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
export function createDetailedEvidenceQuoteVerifier(
  sourceText: string
): DetailedEvidenceQuoteVerifier {
  const haystack = normalizeEvidenceText(sourceText);
  const canonHaystack = canonicalizeDecimals(haystack);

  return (quote, expected) => {
    if (!quote) return { ok: false, code: 'empty_quote' };
    if (!haystack) return { ok: false, code: 'empty_source' };
    const needle = normalizeEvidenceText(quote);
    if (needle.length < MIN_EVIDENCE_QUOTE_LENGTH) {
      return { ok: false, code: 'quote_too_short', detail: `quote_len=${needle.length}` };
    }

    const needleWords = needle.split(' ').filter(Boolean);
    const distinctTokens = new Set(needleWords).size;
    if (distinctTokens < MIN_EVIDENCE_DISTINCT_TOKENS) {
      return {
        ok: false,
        code: 'too_few_distinct_tokens',
        detail: `distinct=${distinctTokens};quote_len=${needle.length}`,
      };
    }

    if (expected !== undefined) {
      const requirementResult = evaluateEvidenceRequirements(needle, expected);
      if (!requirementResult.ok) return requirementResult;
    }

    const canonNeedle = canonicalizeDecimals(needle);
    if (haystack.includes(needle) || canonHaystack.includes(canonNeedle)) {
      return { ok: true, code: 'ok' };
    }

    const words = canonNeedle.split(' ').filter(Boolean);
    if (words.length < 5) {
      return {
        ok: false,
        code: 'quote_not_in_source',
        detail: `words=${words.length};quote_len=${needle.length}`,
      };
    }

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

    if (matchedShingles.length === 0) {
      return {
        ok: false,
        code: 'shingle_no_match',
        detail: `shingles=${windowCount};quote_len=${needle.length}`,
      };
    }
    if (expected === undefined) return { ok: true, code: 'ok' };
    const shingleRequirements = evaluateEvidenceRequirements(matchedShingles.join(' '), expected);
    if (!shingleRequirements.ok) {
      return {
        ok: false,
        code: 'shingle_missing_requirements',
        detail: `inner=${shingleRequirements.code}${shingleRequirements.detail ? `;${shingleRequirements.detail}` : ''}`,
      };
    }
    return { ok: true, code: 'ok' };
  };
}

export function createEvidenceQuoteVerifier(sourceText: string): EvidenceQuoteVerifier {
  const detailedVerifier = createDetailedEvidenceQuoteVerifier(sourceText);
  return (quote, expected) => detailedVerifier(quote, expected).ok;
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
