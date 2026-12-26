import { prefetchEpochZip, prefetchPublicFallbackBenchmarks, extractZipFiles, readResponseBufferWithLimit, MAX_CATALOG_JSON_BYTES, EPOCH_ZIP_URL, EPOCH_SOURCE_URL, SWEBENCH_SOURCE_URL, LIVEBENCH_SOURCE_URL, ARENA_SOURCE_URL, type PrefetchedFallbackFeedResult, type FallbackBenchmarkPrefetchHandle, type SourceFailure, type FetchFn, type PrefetchedEpochZipResult } from './sources';
import {
  isFirstPartyUrl,
  type BenchmarkMetric,
  type BenchmarkMetricProvenance,
  type BenchmarkSourceId,
  type Model,
} from '../../shared/schema';
import { normalizeHtmlToText } from '../../shared/html';
/**
 * 결정적 벤치마크 출처 우선순위 (낮을수록 우선순위 높음)
 * 1) Epoch AI Benchmarking Hub
 * 2) Artificial Analysis Data API
 * 3) 공용 폴백 피드 (SWE-bench -> LiveBench -> Arena -> 1차 모델 카드)
 */
export const BENCHMARK_SOURCE_PRIORITY: Record<BenchmarkSourceId, number> = {
  'epoch-ai': 1,
  'artificial-analysis': 2,
  swebench: 3,
  livebench: 4,
  arena: 5,
  'first-party-card': 6,
};


export function getBenchmarkSourcePriority(source: BenchmarkSourceId): number {
  return BENCHMARK_SOURCE_PRIORITY[source];
}


export function inferBenchmarkSourceFromUrl(
  sourceUrl: string | null | undefined
): BenchmarkSourceId | null {
  if (!sourceUrl) return null;
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase();
    if (host === 'epoch.ai' || host.endsWith('.epoch.ai')) return 'epoch-ai';
    if (host === 'artificialanalysis.ai' || host.endsWith('.artificialanalysis.ai')) {
      return 'artificial-analysis';
    }
    if (host === 'swebench.com' || host.endsWith('.swebench.com')) return 'swebench';
    if (host === 'livebench.ai' || host.endsWith('.livebench.ai')) return 'livebench';
    if (
      host === 'lmarena.ai' ||
      host.endsWith('.lmarena.ai') ||
      host === 'arena.ai' ||
      host.endsWith('.arena.ai')
    ) {
      return 'arena';
    }
    if (isFirstPartyUrl(sourceUrl)) return 'first-party-card';
    return null;
  } catch {
    return null;
  }
}


export interface FallbackBenchmarkEntry {
  displayName: string;
  key: string;
  general: number | null;
  coding: number | null;
  reasoning: number | null;
  source: BenchmarkSourceId;
  sourceUrl: string;
}


export function applyBenchmarkScoresWithPrecedence(
  model: Model,
  candidate: {
    general?: number | null;
    coding?: number | null;
    reasoning?: number | null;
    source: BenchmarkSourceId;
    sourceUrl: string;
    verifiedAt: string;
  }
): boolean {
  if (model.modality !== 'text') return false;
  if (!isFirstPartyUrl(candidate.sourceUrl)) return false;

  const b = model.benchmarks;
  const candidatePriority = getBenchmarkSourcePriority(candidate.source);
  const metrics: BenchmarkMetric[] = ['general', 'coding', 'reasoning'];
  let changed = false;

  const nextProvenance: Partial<Record<BenchmarkMetric, BenchmarkMetricProvenance | null>> = {
    ...(b.provenance ?? {}),
  };

  for (const metric of metrics) {
    const rawVal = candidate[metric] ?? null;
    if (rawVal === null || !Number.isFinite(rawVal) || rawVal < 0 || rawVal > 100) {
      continue;
    }
    const nextScore = round1(rawVal);
    const curScore = b[metric];
    const curProv = nextProvenance[metric] ?? null;
    const curSource =
      curProv?.source ?? (curScore !== null ? inferBenchmarkSourceFromUrl(b.sourceUrl) : null);

    if (curScore === null) {
      b[metric] = nextScore;
      nextProvenance[metric] = {
        source: candidate.source,
        sourceUrl: candidate.sourceUrl,
        verifiedAt: candidate.verifiedAt,
      };
      changed = true;
    } else {
      const curPriority =
        curSource !== null ? getBenchmarkSourcePriority(curSource) : Number.POSITIVE_INFINITY;
      if (candidatePriority < curPriority) {
        b[metric] = nextScore;
        nextProvenance[metric] = {
          source: candidate.source,
          sourceUrl: candidate.sourceUrl,
          verifiedAt: candidate.verifiedAt,
        };
        changed = true;
      } else if (candidatePriority === curPriority) {
        if (Math.abs(curScore - nextScore) >= 0.1) {
          b[metric] = nextScore;
          nextProvenance[metric] = {
            source: candidate.source,
            sourceUrl: candidate.sourceUrl,
            verifiedAt: candidate.verifiedAt,
          };
          changed = true;
        } else if (!curProv) {
          nextProvenance[metric] = {
            source: candidate.source,
            sourceUrl: candidate.sourceUrl,
            verifiedAt: candidate.verifiedAt,
          };
        }
      }
      // candidatePriority > curPriority: never overwrite higher-priority verified scores
    }
  }

  if (Object.keys(nextProvenance).length > 0) {
    b.provenance = nextProvenance;
  }

  // Keep top-level sourceUrl aligned with the highest-priority populated metric for backward compatibility
  let bestSourceUrl: string | null = null;
  let bestPriority = Number.POSITIVE_INFINITY;
  for (const metric of metrics) {
    if (b[metric] === null) continue;
    const prov = b.provenance?.[metric];
    if (prov) {
      const prio = getBenchmarkSourcePriority(prov.source);
      if (prio < bestPriority) {
        bestPriority = prio;
        bestSourceUrl = prov.sourceUrl;
      }
    } else if (b.sourceUrl) {
      const inferred = inferBenchmarkSourceFromUrl(b.sourceUrl);
      const prio = inferred ? getBenchmarkSourcePriority(inferred) : Number.POSITIVE_INFINITY;
      if (prio < bestPriority) {
        bestPriority = prio;
        bestSourceUrl = b.sourceUrl;
      }
    }
  }

  if (bestSourceUrl !== null && b.sourceUrl !== bestSourceUrl) {
    b.sourceUrl = bestSourceUrl;
    changed = true;
  }

  return changed;
}


export const CODING_BENCHES = [
  'FrontierSWE',
  'FrontierCode',
  'MirrorCode',
  'Terminal Bench',
  'Aider polyglot',
  'GSO-Bench',
  'APEX-Agents',
] as const;


export const REASONING_BENCHES = [
  'GPQA diamond',
  'OTIS Mock AIME 2024-2025',
  'FrontierMath-Tiers-1-3-v2-Private',
  'FrontierMath-Tier-4-v2-Private',
  'ARC-AGI-2',
  'CritPt v2',
  'SimpleBench',
  'HLE',
] as const;


export const LAB_PREFIXES = [
  'openai',
  'anthropic',
  'google deepmind',
  'google',
  'meta ai',
  'meta',
  'deepseek',
  'spacexsi',
  'xai',
  'x ai',
  'z ai',
  'zai',
  'alibaba',
  'qwen',
  'minimax',
  'mistral ai',
  'mistralai',
  'mistral',
  'cohere',
  'moonshot',
  'moonshotai',
] as const;


export const BENCHMARK_ALIASES: ReadonlyMap<string, string> = new Map([
  ['nano banana 3', 'gemini nano banana 3'],
  ['gemini nano banana 3', 'nano banana 3'],
  ['glm 5 3 flash', 'glm 5 3 flash'],
  ['muse ember 1 1', 'muse ember 1 1'],
  ['qwen3 8 max', 'qwen 3 8 max'],
  ['qwen 3 8 max', 'qwen3 8 max'],
]);


export interface EpochBenchmarkEntry {
  displayName: string;
  key: string;
  eci: number | null;
  date: string | null;
  org: string | null;
  general: number | null;
  coding: number | null;
  reasoning: number | null;
}


export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}


export function roundPrice(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}


export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}


export function parseCsvLine(line: string): string[] {
  const res: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (c === ',' && !inQ) {
      res.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  res.push(cur);
  return res;
}

/**
 * 엄격한 모델 키 정규화:
 * - 콜론(:) 앞의 제공사 접두어 제거
 * - 선행 연구소/제조사 이름 제거
 * - 구두점/버전 점을 공백으로 통일
 * - `:free`, `(free)` 제거
 * - pro/mini/lite/flash/nano/economy 등 티어 접미사는 절대 제거하지 않음
 */

/**
 * 엄격한 모델 키 정규화:
 * - 콜론(:) 앞의 제공사 접두어 제거
 * - 선행 연구소/제조사 이름 제거
 * - 구두점/버전 점을 공백으로 통일
 * - `:free`, `(free)` 제거
 * - pro/mini/lite/flash/nano/economy 등 티어 접미사는 절대 제거하지 않음
 */
export function normalizeBenchmarkKey(raw: string): string {
  let s = raw.toLowerCase().trim();
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0 && colonIdx < 40 && !s.startsWith('http')) {
    const after = s.slice(colonIdx + 1).trim();
    if (after && !/^(free|batch|tee|exacto|extended)$/i.test(after)) {
      s = after;
    }
  }
  s = s.replace(/:(free|batch|tee|exacto|extended)\b/g, ' ');
  s = s.replace(/\(free\)/g, ' ');
  s = s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const prefix of LAB_PREFIXES) {
    if (s.startsWith(`${prefix} `) && s.length > prefix.length + 2) {
      s = s.slice(prefix.length + 1).trim();
      break;
    }
  }
  return s;
}


export function stripDateStampSuffix(key: string): string {
  return key.replace(/\s+\d{4}$/, '').replace(/\s+preview$/, '').trim();
}


export function lookupBenchmarkEntry(
  index: Map<string, EpochBenchmarkEntry>,
  model: Pick<Model, 'name' | 'apiModelId' | 'id'>
): EpochBenchmarkEntry | null {
  const candidates = [
    normalizeBenchmarkKey(model.name),
    normalizeBenchmarkKey(model.apiModelId.split('/').pop() ?? model.apiModelId),
  ];
  for (const c of candidates) {
    if (!c) continue;
    const direct = index.get(c);
    if (direct) return direct;
    const alias = BENCHMARK_ALIASES.get(c);
    if (alias && index.has(alias)) return index.get(alias)!;
    const stripped = stripDateStampSuffix(c);
    if (stripped !== c && index.has(stripped)) return index.get(stripped)!;
  }
  return null;
}


export function parseEpochBenchmarkData(
  eciCsv: string,
  processedCsv: string
): Map<string, EpochBenchmarkEntry> {
  const entriesByDisplay = new Map<string, EpochBenchmarkEntry>();

  const eciLines = eciCsv.trim().split(/\r?\n/);
  for (const line of eciLines.slice(1)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    const displayName = (cols[1] || cols[0] || '').trim();
    const eci = Number(cols[2]);
    if (!displayName || !Number.isFinite(eci)) continue;
    const date = (cols[5] || '').trim() || null;
    const org = (cols[6] || '').trim() || null;
    const key = normalizeBenchmarkKey(displayName);
    const general = round1(clamp((eci - 110) * (100 / 70), 0, 100));
    entriesByDisplay.set(displayName, {
      displayName,
      key,
      eci,
      date,
      org,
      general,
      coding: null,
      reasoning: null,
    });
  }

  const benchMax = new Map<string, number>();
  const modelScores = new Map<string, Map<string, number>>();
  const procLines = processedCsv.trim().split(/\r?\n/);
  for (const line of procLines.slice(1)) {
    if (!line.trim()) continue;
    const cols = parseCsvLine(line);
    const perf = Number(cols[2]);
    const bench = (cols[3] || '').trim();
    const modelName = (cols[7] || cols[5] || '').trim();
    if (!bench || !modelName || !Number.isFinite(perf) || perf < 0) continue;
    const curMax = benchMax.get(bench) ?? 0;
    if (perf > curMax) benchMax.set(bench, perf);
    let mMap = modelScores.get(modelName);
    if (!mMap) {
      mMap = new Map<string, number>();
      modelScores.set(modelName, mMap);
    }
    const prev = mMap.get(bench);
    if (prev === undefined || perf > prev) mMap.set(bench, perf);
  }

  const avgNormalized = (mMap: Map<string, number>, benches: readonly string[]): number | null => {
    const vals: number[] = [];
    for (const b of benches) {
      const perf = mMap.get(b);
      const maxB = benchMax.get(b);
      if (perf !== undefined && maxB !== undefined && maxB > 0) {
        vals.push(Math.min(100, (perf / maxB) * 95));
      }
    }
    if (vals.length === 0) return null;
    return round1(vals.reduce((sum, v) => sum + v, 0) / vals.length);
  };

  for (const [modelName, mMap] of modelScores) {
    const coding = avgNormalized(mMap, CODING_BENCHES);
    const reasoning = avgNormalized(mMap, REASONING_BENCHES);
    if (coding === null && reasoning === null) continue;
    const existing = entriesByDisplay.get(modelName);
    if (existing) {
      existing.coding = coding;
      existing.reasoning = reasoning;
    } else {
      entriesByDisplay.set(modelName, {
        displayName: modelName,
        key: normalizeBenchmarkKey(modelName),
        eci: null,
        date: null,
        org: null,
        general: null,
        coding,
        reasoning,
      });
    }
  }

  const index = new Map<string, EpochBenchmarkEntry>();
  for (const entry of entriesByDisplay.values()) {
    const keys = [entry.key, stripDateStampSuffix(entry.key)];
    for (const k of keys) {
      if (!k) continue;
      const prev = index.get(k);
      if (!prev) {
        index.set(k, entry);
      } else {
        // Keep the entry with more information (or higher/newer ECI if equal)
        const prevScore =
          (prev.general !== null ? 2 : 0) +
          (prev.coding !== null ? 1 : 0) +
          (prev.reasoning !== null ? 1 : 0);
        const curScore =
          (entry.general !== null ? 2 : 0) +
          (entry.coding !== null ? 1 : 0) +
          (entry.reasoning !== null ? 1 : 0);
        if (curScore > prevScore || (curScore === prevScore && (entry.date ?? '') > (prev.date ?? ''))) {
          index.set(k, entry);
        }
      }
    }
  }
  return index;
}


export function hasActiveTextModelMissingBenchmarks(models: Model[]): boolean {
  return models.some(
    (m) =>
      m.status === 'active' &&
      m.modality === 'text' &&
      (m.benchmarks.general === null ||
        m.benchmarks.coding === null ||
        m.benchmarks.reasoning === null)
  );
}


export async function runEpochBenchmarks(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  failures: SourceFailure[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[],
  prefetchedZip?: Promise<PrefetchedEpochZipResult>
): Promise<Map<string, EpochBenchmarkEntry>> {
  const empty = new Map<string, EpochBenchmarkEntry>();
  const zipRes = await (prefetchedZip ?? prefetchEpochZip(fetchFn, timeoutMs));
  if (!zipRes.ok) {
    failures.push(zipRes.failure);
    return empty;
  }
  let index: Map<string, EpochBenchmarkEntry>;
  try {
    const extracted = extractZipFiles(zipRes.buffer, [
      'epoch_capabilities_index/eci_scores.csv',
      'epoch_capabilities_index/processed_data_for_eci.csv',
    ]);
    const eciCsv = extracted['epoch_capabilities_index/eci_scores.csv'];
    const procCsv = extracted['epoch_capabilities_index/processed_data_for_eci.csv'];
    if (!eciCsv || !procCsv) {
      notes.push('Epoch AI ZIP 내부 필수 CSV 누락 (격리)');
      return empty;
    }
    index = parseEpochBenchmarkData(eciCsv, procCsv);
  } catch (err) {
    failures.push({
      source: 'tier1-epoch-benchmarks',
      url: EPOCH_ZIP_URL,
      error: err instanceof Error ? err.message : String(err),
    });
    return empty;
  }

  let matchedCount = 0;
  for (const model of models) {
    if (model.modality !== 'text') continue;
    const hit = lookupBenchmarkEntry(index, model);
    if (!hit) continue;
    matchedCount++;
    const changed = applyBenchmarkScoresWithPrecedence(model, {
      general: hit.general,
      coding: hit.coding,
      reasoning: hit.reasoning,
      source: 'epoch-ai',
      sourceUrl: EPOCH_SOURCE_URL,
      verifiedAt: nowIso,
    });
    if (changed) {
      model.lastVerifiedAt = nowIso;
      if (!updatedModelIds.includes(model.id)) updatedModelIds.push(model.id);
    }
  }
  notes.push(`Epoch AI Benchmarking Hub 동기화 완료 (모델 매칭 ${matchedCount}/${models.length}개)`);
  return index;
}

/**
 * 0~100 퍼센트 점수를 결정적으로 정규화한다.
 * - allowUnitFraction=true이면 (0, 1] 비율을 0~100으로 환산한다.
 * - 범위 밖(음수, >100, NaN)은 거부하고 null을 반환한다(추측/보간 금지).
 */

/**
 * 0~100 퍼센트 점수를 결정적으로 정규화한다.
 * - allowUnitFraction=true이면 (0, 1] 비율을 0~100으로 환산한다.
 * - 범위 밖(음수, >100, NaN)은 거부하고 null을 반환한다(추측/보간 금지).
 */
export function calibratePercentageScore(raw: unknown, allowUnitFraction = false): number | null {
  if (raw === null || raw === undefined) return null;
  let hadPercentSign = false;
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    hadPercentSign = trimmed.endsWith('%');
    const cleaned = trimmed.replace(/%$/, '').trim();
    if (!cleaned) return null;
    num = Number(cleaned);
  } else {
    return null;
  }
  if (!Number.isFinite(num) || num < 0) return null;
  if (allowUnitFraction && !hadPercentSign && num > 0 && num <= 1) {
    num = num * 100;
  }
  if (num > 100) return null;
  return round1(num);
}

/**
 * LMArena / Chatbot Arena Elo 점수를 0~100 스케일로 결정적으로 보정한다.
 * - 유효한 Elo 범위 [600, 2200] 밖의 값은 비정상 데이터로 거부(null).
 * - [1000, 1500] Elo 구간을 선형으로 [0, 100]에 매핑한다 (1250→50.0, 1400→80.0, 1500→100.0).
 */

/**
 * LMArena / Chatbot Arena Elo 점수를 0~100 스케일로 결정적으로 보정한다.
 * - 유효한 Elo 범위 [600, 2200] 밖의 값은 비정상 데이터로 거부(null).
 * - [1000, 1500] Elo 구간을 선형으로 [0, 100]에 매핑한다 (1250→50.0, 1400→80.0, 1500→100.0).
 */
export function calibrateArenaElo(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isFinite(num) || num < 600 || num > 2200) return null;
  return round1(clamp((num - 1000) / 5, 0, 100));
}


export function registerFallbackEntry(
  index: Map<string, FallbackBenchmarkEntry>,
  entry: FallbackBenchmarkEntry,
  preferOverride = false
): void {
  const keys = [entry.key, stripDateStampSuffix(entry.key)];
  const alias = BENCHMARK_ALIASES.get(entry.key);
  if (alias) keys.push(alias);
  for (const k of keys) {
    if (!k) continue;
    const prev = index.get(k);
    if (!prev) {
      index.set(k, entry);
    } else if (preferOverride) {
      index.set(k, {
        ...prev,
        general: entry.general ?? prev.general,
        coding: entry.coding ?? prev.coding,
        reasoning: entry.reasoning ?? prev.reasoning,
      });
    } else {
      const prevCount =
        (prev.general !== null ? 1 : 0) +
        (prev.coding !== null ? 1 : 0) +
        (prev.reasoning !== null ? 1 : 0);
      const curCount =
        (entry.general !== null ? 1 : 0) +
        (entry.coding !== null ? 1 : 0) +
        (entry.reasoning !== null ? 1 : 0);
      if (curCount > prevCount) {
        index.set(k, entry);
      }
    }
  }
}


export function lookupFallbackBenchmarkEntry(
  index: Map<string, FallbackBenchmarkEntry>,
  model: Pick<Model, 'name' | 'apiModelId' | 'id'>
): FallbackBenchmarkEntry | null {
  const candidates = [
    normalizeBenchmarkKey(model.name),
    normalizeBenchmarkKey(model.apiModelId.split('/').pop() ?? model.apiModelId),
  ];
  for (const c of candidates) {
    if (!c) continue;
    const direct = index.get(c);
    if (direct) return direct;
    const alias = BENCHMARK_ALIASES.get(c);
    if (alias && index.has(alias)) return index.get(alias)!;
    const stripped = stripDateStampSuffix(c);
    if (stripped !== c && index.has(stripped)) return index.get(stripped)!;
  }
  return null;
}

/**
 * SWE-bench 공식 리더보드 JSON / HTML 임베디드 데이터 파서 (coding 전용)
 */

/**
 * SWE-bench 공식 리더보드 JSON / HTML 임베디드 데이터 파서 (coding 전용)
 */
export function parseSweBenchData(payload: unknown): Map<string, FallbackBenchmarkEntry> {
  const index = new Map<string, FallbackBenchmarkEntry>();
  if (payload === null || payload === undefined) return index;

  let resolvedPayload: unknown = payload;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) return index;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      resolvedPayload = JSON.parse(trimmed);
    } else {
      const scriptMatch = trimmed.match(
        /<script\b[^>]*\bid=["']leaderboard-data["'][^>]*>([\s\S]*?)<\/script>/i
      );
      if (!scriptMatch) return index;
      const embeddedJson = scriptMatch[1].trim();
      if (!embeddedJson) return index;
      resolvedPayload = JSON.parse(embeddedJson);
    }
  }

  if (!resolvedPayload || typeof resolvedPayload !== 'object') return index;

  const verifiedKeys = new Set<string>();

  const extractCandidateNames = (obj: Record<string, unknown>): string[] => {
    const rawNames: string[] = [];
    const pushIfNonEmpty = (val: unknown): void => {
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed) rawNames.push(trimmed);
      }
    };
    pushIfNonEmpty(obj.model_display);
    if (Array.isArray(obj.model)) {
      for (const m of obj.model) pushIfNonEmpty(m);
    } else {
      pushIfNonEmpty(obj.model);
    }
    pushIfNonEmpty(obj.model_name);
    pushIfNonEmpty(obj.name);
    return Array.from(new Set(rawNames));
  };

  const extractList = (
    list: unknown[],
    isVerified: boolean
  ): void => {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const candidateNames = extractCandidateNames(obj);
      if (candidateNames.length === 0) continue;
      const coding = calibratePercentageScore(
        obj.resolved ?? obj.resolved_rate ?? obj.percent_resolved ?? obj.score,
        true
      );
      if (coding === null) continue;
      for (const nameRaw of candidateNames) {
        const key = normalizeBenchmarkKey(nameRaw);
        if (!key) continue;
        let preferOverride = false;
        if (isVerified) {
          const prev = index.get(key);
          if (!verifiedKeys.has(key)) {
            preferOverride = true;
            verifiedKeys.add(key);
          } else if (prev && (prev.coding === null || coding > prev.coding)) {
            preferOverride = true;
          }
        }
        registerFallbackEntry(
          index,
          {
            displayName: nameRaw,
            key,
            general: null,
            coding,
            reasoning: null,
            source: 'swebench',
            sourceUrl: SWEBENCH_SOURCE_URL,
          },
          preferOverride
        );
      }
    }
  };

  const extractLeaderboards = (leaderboards: unknown[]): void => {
    // Non-verified splits first, then Verified split overrides for highest fidelity
    const nonVerified: unknown[] = [];
    const verified: unknown[] = [];
    for (const lb of leaderboards) {
      if (!lb || typeof lb !== 'object') continue;
      const lbObj = lb as Record<string, unknown>;
      const lbName = String(lbObj.name ?? '').toLowerCase();
      const results = Array.isArray(lbObj.results) ? lbObj.results : [];
      if (lbName.includes('verified')) {
        verified.push(...results);
      } else {
        nonVerified.push(...results);
      }
    }
    extractList(nonVerified, false);
    extractList(verified, true);
  };

  if (Array.isArray(resolvedPayload)) {
    const isLeaderboardArray = resolvedPayload.some(
      (item) => item && typeof item === 'object' && Array.isArray((item as Record<string, unknown>).results)
    );
    if (isLeaderboardArray) {
      extractLeaderboards(resolvedPayload);
    } else {
      extractList(resolvedPayload, false);
    }
    return index;
  }

  const root = resolvedPayload as Record<string, unknown>;
  if (Array.isArray(root.leaderboards)) {
    extractLeaderboards(root.leaderboards);
    return index;
  }

  if (Array.isArray(root.results)) {
    extractList(root.results, false);
  }
  return index;
}

/**
 * LiveBench 공개 테이블 (CSV 또는 JSON) 파서 (general, coding, reasoning)
 */

/**
 * LiveBench 공개 테이블 (CSV 또는 JSON) 파서 (general, coding, reasoning)
 */
export function parseLiveBenchData(raw: string | unknown): Map<string, FallbackBenchmarkEntry> {
  const index = new Map<string, FallbackBenchmarkEntry>();

  if (typeof raw === 'string') {
    const lines = raw.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return index;
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const findCol = (patterns: RegExp[]): number =>
      headers.findIndex((h) => patterns.some((p) => p.test(h)));
    const modelCol = findCol([/^model$/, /^model[_\s-]?name$/, /^name$/]);
    const generalCol = findCol([/^global[_\s-]?average$/, /^average$/, /^overall$/]);
    const codingCol = findCol([/^coding[_\s-]?average$/, /^coding$/]);
    const reasoningCol = findCol([/^reasoning[_\s-]?average$/, /^reasoning$/]);
    if (modelCol === -1) return index;

    for (const line of lines.slice(1)) {
      const cols = parseCsvLine(line);
      const nameRaw = (cols[modelCol] ?? '').trim();
      if (!nameRaw) continue;
      const key = normalizeBenchmarkKey(nameRaw);
      if (!key) continue;
      const general = generalCol >= 0 ? calibratePercentageScore(cols[generalCol], false) : null;
      const coding = codingCol >= 0 ? calibratePercentageScore(cols[codingCol], false) : null;
      const reasoning = reasoningCol >= 0 ? calibratePercentageScore(cols[reasoningCol], false) : null;
      if (general === null && coding === null && reasoning === null) continue;
      registerFallbackEntry(index, {
        displayName: nameRaw,
        key,
        general,
        coding,
        reasoning,
        source: 'livebench',
        sourceUrl: LIVEBENCH_SOURCE_URL,
      });
    }
    return index;
  }

  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
      ? (raw as { data: unknown[] }).data
      : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const nameRaw = String(obj.model ?? obj.model_name ?? obj.name ?? '').trim();
    if (!nameRaw) continue;
    const key = normalizeBenchmarkKey(nameRaw);
    if (!key) continue;
    const general = calibratePercentageScore(
      obj.global_average ?? obj['Global Average'] ?? obj.average ?? obj.overall,
      false
    );
    const coding = calibratePercentageScore(
      obj.coding_average ?? obj['Coding Average'] ?? obj.coding,
      false
    );
    const reasoning = calibratePercentageScore(
      obj.reasoning_average ?? obj['Reasoning Average'] ?? obj.reasoning,
      false
    );
    if (general === null && coding === null && reasoning === null) continue;
    registerFallbackEntry(index, {
      displayName: nameRaw,
      key,
      general,
      coding,
      reasoning,
      source: 'livebench',
      sourceUrl: LIVEBENCH_SOURCE_URL,
    });
  }
  return index;
}

/**
 * LMArena / Chatbot Arena 리더보드 (JSON 또는 CSV) 파서 (general, 선택적 coding)
 */

/**
 * LMArena / Chatbot Arena 리더보드 (JSON 또는 CSV) 파서 (general, 선택적 coding)
 */
export function parseArenaLeaderboardData(
  raw: string | unknown
): Map<string, FallbackBenchmarkEntry> {
  const index = new Map<string, FallbackBenchmarkEntry>();

  if (typeof raw === 'string') {
    const lines = raw.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return index;
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const findCol = (patterns: RegExp[]): number =>
      headers.findIndex((h) => patterns.some((p) => p.test(h)));
    const modelCol = findCol([/^model$/, /^model[_\s-]?name$/, /^name$/]);
    const eloCol = findCol([/^arena[_\s-]?score$/, /^rating$/, /^elo$/, /^score$/]);
    const codingEloCol = findCol([/^coding[_\s-]?rating$/, /^coding[_\s-]?elo$/, /^coding[_\s-]?score$/]);
    if (modelCol === -1 || (eloCol === -1 && codingEloCol === -1)) return index;

    for (const line of lines.slice(1)) {
      const cols = parseCsvLine(line);
      const nameRaw = (cols[modelCol] ?? '').trim();
      if (!nameRaw) continue;
      const key = normalizeBenchmarkKey(nameRaw);
      if (!key) continue;
      const general = eloCol >= 0 ? calibrateArenaElo(cols[eloCol]) : null;
      const coding = codingEloCol >= 0 ? calibrateArenaElo(cols[codingEloCol]) : null;
      if (general === null && coding === null) continue;
      registerFallbackEntry(index, {
        displayName: nameRaw,
        key,
        general,
        coding,
        reasoning: null,
        source: 'arena',
        sourceUrl: ARENA_SOURCE_URL,
      });
    }
    return index;
  }

  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Array.isArray((raw as { data?: unknown }).data)
        ? (raw as { data: unknown[] }).data
        : Array.isArray((raw as { models?: unknown }).models)
          ? (raw as { models: unknown[] }).models
          : []
      : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const nameRaw = String(obj.model ?? obj.model_name ?? obj.name ?? '').trim();
    if (!nameRaw) continue;
    const key = normalizeBenchmarkKey(nameRaw);
    if (!key) continue;
    const general = calibrateArenaElo(
      obj.arena_score ?? obj.rating ?? obj.elo ?? obj.overall_elo ?? obj.score
    );
    const coding = calibrateArenaElo(
      obj.coding_rating ?? obj.coding_elo ?? obj.coding_score
    );
    if (general === null && coding === null) continue;
    registerFallbackEntry(index, {
      displayName: nameRaw,
      key,
      general,
      coding,
      reasoning: null,
      source: 'arena',
      sourceUrl: ARENA_SOURCE_URL,
    });
  }
  return index;
}


export const FIRST_PARTY_CARD_BENCHMARK_PATTERNS: Record<BenchmarkMetric, RegExp[]> = {
  coding: [
    /\bswe[-\s]?bench(?:\s+verified)?\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\blivecodebench\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\baider\s+polyglot\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
  ],
  reasoning: [
    /\bgpqa(?:\s+diamond)?\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\baime(?:\s+202[456])?\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\barc[-\s]?agi[-\s]?2\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\b(?:humanity'?s\s+last\s+exam|hle)\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
  ],
  general: [
    /\bmmlu[-\s]?pro\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
    /\bmmlu\s*[:=\-–—]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|\/\s*100)/gi,
  ],
};


export function findModelMentions(textLower: string, model: Pick<Model, 'name' | 'apiModelId'>): number[] {
  const slug = (model.apiModelId.split('/').pop() ?? model.apiModelId).replace(/:free$/i, '').toLowerCase();
  const terms = [...new Set([model.name.toLowerCase().trim(), slug.trim()])].filter(
    (t) => t.length >= 4
  );
  const positions: number[] = [];
  for (const term of terms) {
    let idx = textLower.indexOf(term);
    while (idx !== -1) {
      positions.push(idx);
      idx = textLower.indexOf(term, idx + term.length);
    }
  }
  return positions;
}


export function upperBound(sorted: readonly number[], target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}


export function nearestMentionDistances(
  sortedPositions: readonly number[],
  matchIdx: number
): { precedingDist: number; overallDist: number } {
  const ub = upperBound(sortedPositions, matchIdx);
  const precedingDist = ub > 0 ? matchIdx - sortedPositions[ub - 1] : Number.POSITIVE_INFINITY;
  const followingDist =
    ub < sortedPositions.length ? sortedPositions[ub] - matchIdx : Number.POSITIVE_INFINITY;
  return {
    precedingDist,
    overallDist: precedingDist < followingDist ? precedingDist : followingDist,
  };
}

/**
 * 1차 공식 모델 카드(HTML/텍스트)에서 명시적으로 표기된 표준 벤치마크 점수를
 * 결정적으로 추출한다 (0~100% 또는 /100 명시 표기만 인정, 추측·보간 금지).
 */

/**
 * 1차 공식 모델 카드(HTML/텍스트)에서 명시적으로 표기된 표준 벤치마크 점수를
 * 결정적으로 추출한다 (0~100% 또는 /100 명시 표기만 인정, 추측·보간 금지).
 */
export function parseFirstPartyModelCardBenchmarks(
  rawText: string,
  sourceUrl: string,
  targetModels: ReadonlyArray<Pick<Model, 'id' | 'apiModelId' | 'name' | 'modality'>>
): Map<string, FallbackBenchmarkEntry> {
  const out = new Map<string, FallbackBenchmarkEntry>();
  if (!rawText || !isFirstPartyUrl(sourceUrl)) return out;
  const textModels = targetModels.filter((m) => m.modality === 'text');
  if (textModels.length === 0) return out;

  const text = /<[a-z][\s\S]*>/i.test(rawText) ? normalizeHtmlToText(rawText, 60000) : rawText;
  const textLower = text.toLowerCase();

  const mentionsByModelId = new Map<string, number[]>();
  for (const model of textModels) {
    const pos = findModelMentions(textLower, model);
    if (pos.length > 0) {
      pos.sort((a, b) => a - b);
      mentionsByModelId.set(model.id, pos);
    }
  }
  if (mentionsByModelId.size === 0) return out;

  const singleTargetMode = textModels.length === 1;
  const maxWindowChars = 240;

  const scoresByModelId = new Map<string, Record<BenchmarkMetric, number[]>>();
  for (const modelId of mentionsByModelId.keys()) {
    scoresByModelId.set(modelId, {
      general: [],
      coding: [],
      reasoning: [],
    });
  }
  const singleTargetScores = singleTargetMode
    ? (scoresByModelId.get(textModels[0].id) ?? null)
    : null;

  for (const metric of ['general', 'coding', 'reasoning'] as const) {
    for (const pattern of FIRST_PARTY_CARD_BENCHMARK_PATTERNS[metric]) {
      const re = new RegExp(pattern.source, pattern.flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        const calibrated = calibratePercentageScore(match[1], false);
        if (calibrated === null) continue;

        if (singleTargetScores) {
          singleTargetScores[metric].push(calibrated);
          continue;
        }

        const matchIdx = match.index;
        let bestPrecedingOwner: string | null = null;
        let bestPrecedingDist = Number.POSITIVE_INFINITY;
        let bestOverallDist = Number.POSITIVE_INFINITY;
        let bestOverallOwners: string[] = [];

        for (const [mId, positions] of mentionsByModelId) {
          const { precedingDist, overallDist } = nearestMentionDistances(positions, matchIdx);
          if (precedingDist <= maxWindowChars && precedingDist < bestPrecedingDist) {
            bestPrecedingDist = precedingDist;
            bestPrecedingOwner = mId;
          }
          if (bestPrecedingOwner === null && overallDist <= maxWindowChars) {
            if (overallDist < bestOverallDist) {
              bestOverallDist = overallDist;
              bestOverallOwners = [mId];
            } else if (overallDist === bestOverallDist) {
              bestOverallOwners.push(mId);
            }
          }
        }

        if (bestPrecedingOwner !== null) {
          scoresByModelId.get(bestPrecedingOwner)![metric].push(calibrated);
        } else {
          for (const ownerId of bestOverallOwners) {
            scoresByModelId.get(ownerId)![metric].push(calibrated);
          }
        }
      }
    }
  }

  const avg = (vals: number[]): number | null =>
    vals.length > 0 ? round1(vals.reduce((s, v) => s + v, 0) / vals.length) : null;

  for (const model of textModels) {
    const scoresByMetric = scoresByModelId.get(model.id);
    if (!scoresByMetric) continue;

    const general = avg(scoresByMetric.general);
    const coding = avg(scoresByMetric.coding);
    const reasoning = avg(scoresByMetric.reasoning);
    if (general === null && coding === null && reasoning === null) continue;

    out.set(model.id, {
      displayName: model.name,
      key: normalizeBenchmarkKey(model.name),
      general,
      coding,
      reasoning,
      source: 'first-party-card',
      sourceUrl,
    });
  }

  return out;
}


export async function runPublicFallbackBenchmarks(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  warnings: string[],
  notes: string[],
  nowIso: string,
  updatedModelIds: string[],
  prefetchedFeeds?: FallbackBenchmarkPrefetchHandle | null
): Promise<void> {
  if (!hasActiveTextModelMissingBenchmarks(models)) {
    prefetchedFeeds?.abort();
    return;
  }

  const { sweUrl, liveUrl, arenaUrl, sweRes, liveRes, arenaRes } = await (
    prefetchedFeeds?.promise ?? prefetchPublicFallbackBenchmarks(fetchFn, timeoutMs)
  );

  const parseFeed = async (
    label: string,
    sourceId: string,
    url: string | null,
    res: PrefetchedFallbackFeedResult | null,
    parser: (data: string | unknown) => Map<string, FallbackBenchmarkEntry>
  ): Promise<Map<string, FallbackBenchmarkEntry>> => {
    if (!url || !res) {
      return new Map();
    }
    if (!res.ok) {
      warnings.push(
        `${label} 폴백 벤치마크 수집 실패 (${sourceId}, ${res.failure.url}): ${res.failure.error}`
      );
      return new Map();
    }
    try {
      const trimmed = res.data.trim();
      if (!trimmed) return new Map();
      let parsedData: string | unknown = trimmed;
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        parsedData = JSON.parse(trimmed);
      }
      const index = parser(parsedData);
      notes.push(`${label} 폴백 벤치마크 수집 완료 (항목 ${index.size}개)`);
      return index;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      warnings.push(`${label} 폴백 벤치마크 파싱 실패 (${sourceId}, ${url}): ${errorMessage}`);
      return new Map();
    }
  };

  const sweIndex = await parseFeed(
    'SWE-bench',
    'tier1-swebench',
    sweUrl,
    sweRes,
    parseSweBenchData
  );
  const liveIndex = await parseFeed(
    'LiveBench',
    'tier1-livebench',
    liveUrl,
    liveRes,
    parseLiveBenchData
  );
  const arenaIndex = await parseFeed(
    'LMArena',
    'tier1-arena',
    arenaUrl,
    arenaRes,
    parseArenaLeaderboardData
  );

  // Apply in deterministic precedence order: SWE-bench -> LiveBench -> Arena
  const orderedIndices: Array<Map<string, FallbackBenchmarkEntry>> = [
    sweIndex,
    liveIndex,
    arenaIndex,
  ];
  let filledModels = 0;
  for (const model of models) {
    if (model.modality !== 'text') continue;
    let modelChanged = false;
    for (const idx of orderedIndices) {
      if (idx.size === 0) continue;
      const hit = lookupFallbackBenchmarkEntry(idx, model);
      if (!hit) continue;
      const changed = applyBenchmarkScoresWithPrecedence(model, {
        general: hit.general,
        coding: hit.coding,
        reasoning: hit.reasoning,
        source: hit.source,
        sourceUrl: hit.sourceUrl,
        verifiedAt: nowIso,
      });
      if (changed) modelChanged = true;
    }
    if (modelChanged) {
      filledModels++;
      model.lastVerifiedAt = nowIso;
      if (!updatedModelIds.includes(model.id)) updatedModelIds.push(model.id);
    }
  }

  if (filledModels > 0) {
    notes.push(`공용 폴백 벤치마크 보강 완료 (${filledModels}개 모델)`);
  }
}

