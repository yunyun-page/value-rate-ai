#!/usr/bin/env tsx
/**
 * Artificial Analysis 공개 리더보드(/leaderboards/models) 동기화 스크립트.
 * - API 키 없이 공개 SSR RSC 페이로드에서 모든 모델 릴리스의 Intelligence Index,
 *   코딩/추론 세부 점수, 실측 비용/속도(tok/s, TTFT), effort별 변형을 파싱한다.
 * - 단일 척도 일관성을 위해 AA에 없는 텍스트 모델의 구 Epoch 점수는 null로 초기화한다.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EffortLevel, Model, ModelEffortBenchmark } from '../shared/schema';

export const AA_LEADERBOARD_URL = 'https://artificialanalysis.ai/leaderboards/models';

interface AaReleaseEntry {
  releaseSlug: string;
  releaseName: string;
  name: string;
  suffix: string;
  deprecated: boolean;
  isReasoning: boolean;
  isOpenWeights: boolean;
  intelligenceIndex: number | null;
  scores: Record<string, number | null>;
  intelligenceIndexCostPerTask: number | null;
  intelligenceIndexTimePerTask: number | null;
  price1mInputTokens: number | null;
  cacheHitPrice: number | null;
  price1mOutputTokens: number | null;
  outputSpeed: number | null;
  timeToFirstAnswerToken: number | null;
}

const EXPLICIT_AA_ALIASES: Record<string, string[]> = {
  'mistralai-mistral-5-flash': ['mistral-5-0-flash', 'mistral 5 flash'],
  'mistralai-mistral-5-nano': ['mistral-5-0-nano', 'mistral 5 nano'],
  'openai-gpt-6-sol': ['gpt-6-sol-daybreak-blue', 'gpt 6 sol'],
  'deepseek-v4.1-flash': ['deepseek-v4-1-flash', 'deepseek v4 1 flash 1214'],
  'deepseek-deepseek-v4-pro': ['deepseek-v4-pro', 'deepseek v4 pro 0813'],
  'meta-muse-ember-1.1': ['muse-ember-1-1', 'muse ember 1 1'],
  'meta-muse-ember-1.1-paid': ['muse-ember-1-1', 'muse ember 1 1'],
  'qwen3.8-flash': ['qwen3-8-flash-next', 'qwen3 8 flash next'],
  'glm-5.3-flash': ['glm-5-3-flash', 'glm 5 3 flash'],
  'glm-5.4': ['glm-5-4', 'glm 5 4'],
  'z-ai-glm-5.4': ['glm-5-4', 'glm 5 4'],
  'moonshotai-kimi-k3.1-pro': ['kimi-k3-1-pro', 'kimi k3 1 pro'],
  'moonshotai-kimi-k3.2-flash': ['kimi-k3-2-flash', 'kimi k3 2 flash'],
  'qwen-qwen4-max': ['qwen4-max', 'qwen4 max'],
  'qwen-qwen4-35b-a3b': ['qwen4-35b-a3b', 'qwen4 35b a3b'],
  'gemini-3.5-flash-lite': ['gemini-3-5-flash-lite', 'gemini 3 5 flash lite'],
  'google-gemini-4-neon': ['gemini-4-neon', 'gemini 4 neon'],
  'google-gemini-4-carbon': ['gemini-4-carbon', 'gemini 4 carbon'],
  'google-gemini-4-hydrogen': ['gemini-4-hydrogen', 'gemini 4 hydrogen'],
  'google-gemini-4-argon': ['gemini-4-argon', 'gemini 4 argon'],
  'google-gemini-helium': ['gemini-helium', 'gemini helium'],
  'x-ai-grok-4-7': ['grok-4-7', 'grok 4 7'],
  'anthropic-claude-opus-5-6': ['claude-opus-5-6', 'claude opus 5 6'],
  'anthropic-claude-sonnet-5-6': ['claude-sonnet-5-6', 'claude sonnet 5 6'],
  'anthropic-claude-fable-5-2': ['claude-fable-5-2', 'claude fable 5 2'],
  'anthropic-claude-haiku-5-5': ['claude-haiku-5-5', 'claude haiku 5 5'],
  'openai-gpt-6-3-astra': ['gpt-6-3-astra', 'gpt 6 3 astra'],
  'openai-gpt-6-2-sol': ['gpt-6-2-sol', 'gpt 6 2 sol'],
  'openai-gpt-6-1-terra': ['gpt-6-1-terra', 'gpt 6 1 terra'],
  'openai-gpt-6-luna': ['gpt-6-luna', 'gpt 6 luna'],
  'meta-muse-wonder': ['muse-wonder', 'muse wonder'],
  'meta-muse-glimmer-1.5': ['muse-glimmer-1-5', 'muse glimmer 1 5'],
  'meta-muse-spark-open': ['muse-spark-open', 'muse spark open'],
  'tencent-hy4.1-flash': ['tencent-hy4-1-flash', 'hy4 1 flash', 'hy4-1-flash'],
  'tencent-hy4-flash': ['tencent-hy4-flash', 'tencent hy4 flash', 'hy4 flash'],
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function toTimeMinutes(sec: number | null): number | null {
  return sec !== null && Number.isFinite(sec) && sec > 0
    ? Math.round((sec / 60) * 100) / 100
    : null;
}

function normKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(openai|anthropic|google deepmind|google|meta ai|meta|deepseek|x-?ai|z-?ai|qwen|mistralai|mistral|moonshotai|cohere|minimax)[/: ]+/i, '')
    .replace(/:free$/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractBalancedJsonObject(src: string, startIdx: number): { json: string; endIdx: number } | null {
  if (src[startIdx] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { json: src.slice(startIdx, i + 1), endIdx: i + 1 };
      }
    }
  }
  return null;
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseAaEntriesFromHtml(html: string): AaReleaseEntry[] {
  const unescaped = html.replace(/\\"/g, '"');
  const entries: AaReleaseEntry[] = [];
  const marker = '"release":{"slug":';
  let pos = 0;

  while (true) {
    const hit = unescaped.indexOf(marker, pos);
    if (hit < 0) break;
    // Walk back to the enclosing object's '{'
    const objStart = unescaped.lastIndexOf('{"id":"', hit);
    if (objStart < 0 || hit - objStart > 120) {
      pos = hit + marker.length;
      continue;
    }
    const balanced = extractBalancedJsonObject(unescaped, objStart);
    if (!balanced) {
      pos = hit + marker.length;
      continue;
    }
    pos = balanced.endIdx;
    try {
      const obj = JSON.parse(balanced.json) as Record<string, unknown>;
      const release = obj.release as { slug?: unknown; name?: unknown } | undefined;
      if (!release || typeof release.slug !== 'string' || typeof release.name !== 'string') continue;
      const intelligenceIndex = toFiniteNumber(obj.intelligenceIndex);
      const rawScores = (obj.scores && typeof obj.scores === 'object' ? obj.scores : {}) as Record<string, unknown>;
      const scores: Record<string, number | null> = {};
      for (const [k, v] of Object.entries(rawScores)) {
        scores[k] = toFiniteNumber(v);
      }
      entries.push({
        releaseSlug: release.slug,
        releaseName: release.name,
        name: typeof obj.name === 'string' ? obj.name : release.name,
        suffix: typeof obj.suffix === 'string' ? obj.suffix : '',
        deprecated: obj.deprecated === true,
        isReasoning: obj.isReasoning === true,
        isOpenWeights: obj.isOpenWeights === true,
        intelligenceIndex,
        scores,
        intelligenceIndexCostPerTask: toFiniteNumber(obj.intelligenceIndexCostPerTask),
        intelligenceIndexTimePerTask: toFiniteNumber(obj.intelligenceIndexTimePerTask),
        price1mInputTokens: toFiniteNumber(obj.price1mInputTokens),
        cacheHitPrice: toFiniteNumber(obj.cacheHitPrice),
        price1mOutputTokens: toFiniteNumber(obj.price1mOutputTokens),
        outputSpeed: toFiniteNumber(obj.outputSpeed),
        timeToFirstAnswerToken: toFiniteNumber(obj.timeToFirstAnswerToken),
      });
    } catch {
      // ignore malformed fragment
    }
  }
  return entries;
}

function avgPct(scores: Record<string, number | null>, keys: string[]): number | null {
  const vals = keys
    .map((k) => scores[k])
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0 && v <= 1);
  if (vals.length === 0) return null;
  const mean = vals.reduce((sum, v) => sum + v, 0) / vals.length;
  return round1(Math.max(0, Math.min(100, mean * 100)));
}

function mapEffort(suffix: string): EffortLevel | null {
  const s = suffix.trim().toLowerCase();
  if (!s) return null;
  if (s.includes('non-reasoning') || s.includes('none') || s.includes('minimal')) return 'none';
  if (s.includes('low')) return 'low';
  if (s.includes('med')) return 'medium';
  if (s.includes('xhigh')) return 'xhigh';
  if (s.includes('max')) return 'max';
  if (s.includes('high')) return 'high';
  return null;
}

function pickRepresentative(group: AaReleaseEntry[]): AaReleaseEntry {
  const active = group.filter((e) => !e.deprecated && e.intelligenceIndex !== null);
  const pool = active.length > 0 ? active : group.filter((e) => e.intelligenceIndex !== null);
  const target = pool.length > 0 ? pool : group;
  return [...target].sort((a, b) => {
    const sa = a.intelligenceIndex ?? -1;
    const sb = b.intelligenceIndex ?? -1;
    if (sb !== sa) return sb - sa;
    return a.name.localeCompare(b.name);
  })[0];
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const root = process.cwd();
  const res = await fetch(AA_LEADERBOARD_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ValueRateAI/1.0)' },
  });
  if (!res.ok) {
    throw new Error(`Artificial Analysis fetch failed: HTTP ${res.status}`);
  }
  const html = await res.text();
  const aaEntries = parseAaEntriesFromHtml(html);

  const bySlug = new Map<string, AaReleaseEntry[]>();
  const byNorm = new Map<string, AaReleaseEntry[]>();
  for (const entry of aaEntries) {
    const slug = entry.releaseSlug.toLowerCase();
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug)!.push(entry);

    for (const k of [normKey(entry.releaseName), normKey(entry.releaseSlug), normKey(entry.name)]) {
      if (!k) continue;
      if (!byNorm.has(k)) byNorm.set(k, []);
      byNorm.get(k)!.push(entry);
    }
  }

  const modelsPath = resolve(root, 'data/models.json');
  const models = JSON.parse(readFileSync(modelsPath, 'utf8')) as Model[];
  const nowIso = new Date().toISOString();

  let matched = 0;
  let clearedNonAa = 0;

  for (const model of models) {
    if (model.modality !== 'text') continue;

    let group: AaReleaseEntry[] | undefined;
    const explicit = EXPLICIT_AA_ALIASES[model.id] ?? [];
    for (const alias of explicit) {
      group = bySlug.get(alias.toLowerCase()) ?? byNorm.get(normKey(alias));
      if (group && group.length > 0) break;
    }
    if (!group || group.length === 0) {
      for (const candidate of [model.name, model.apiModelId.split('/').pop() ?? model.apiModelId, model.id]) {
        group = byNorm.get(normKey(candidate));
        if (group && group.length > 0) break;
      }
    }

    if (!group || group.length === 0) {
      // 단일 척도 일관성: AA 미수록 모델은 Epoch AI 점수를 비워 혼재를 방지한다.
      model.benchmarks = {
        general: null,
        coding: null,
        reasoning: null,
        sourceUrl: null,
      };
      clearedNonAa++;
      continue;
    }

    const rep = pickRepresentative(group);
    const general = rep.intelligenceIndex !== null ? round1(Math.max(0, Math.min(100, rep.intelligenceIndex))) : null;
    const coding = avgPct(rep.scores, ['frontiercode-2-0', 'terminalbench-4-1', 'terminalbench-4-0']);
    const reasoning = avgPct(rep.scores, ['hle-diamond', 'critpt-v2-hard', 'frontierphysics']);
    const hasAny = general !== null || coding !== null || reasoning !== null;

    model.benchmarks = {
      general,
      coding,
      reasoning,
      sourceUrl: hasAny ? AA_LEADERBOARD_URL : null,
      ...(hasAny
        ? {
            provenance: {
              ...(general !== null
                ? {
                    general: {
                      source: 'artificial-analysis' as const,
                      sourceUrl: AA_LEADERBOARD_URL,
                      verifiedAt: nowIso,
                    },
                  }
                : {}),
              ...(coding !== null
                ? {
                    coding: {
                      source: 'artificial-analysis' as const,
                      sourceUrl: AA_LEADERBOARD_URL,
                      verifiedAt: nowIso,
                    },
                  }
                : {}),
              ...(reasoning !== null
                ? {
                    reasoning: {
                      source: 'artificial-analysis' as const,
                      sourceUrl: AA_LEADERBOARD_URL,
                      verifiedAt: nowIso,
                    },
                  }
                : {}),
            },
          }
        : {}),
    };

    const effortMap = new Map<EffortLevel, ModelEffortBenchmark>();
    const orderedGroup = [...group].sort((a, b) => Number(b.deprecated) - Number(a.deprecated));
    for (const item of orderedGroup) {
      const effort = mapEffort(item.suffix);
      if (!effort || item.intelligenceIndex === null) continue;
      const effCoding = avgPct(item.scores, ['frontiercode-2-0', 'terminalbench-4-1', 'terminalbench-4-0']);
      const effReasoning = avgPct(item.scores, ['hle-diamond', 'critpt-v2-hard', 'frontierphysics']);
      const multDefault =
        effort === 'low' ? 1.5 : effort === 'medium' ? 4 : effort === 'high' ? 8 : effort === 'xhigh' ? 14 : effort === 'max' ? 20 : 1;
      const effTimeMin = toTimeMinutes(item.intelligenceIndexTimePerTask);
      effortMap.set(effort, {
        effort,
        overallScore: round1(Math.max(0, Math.min(100, item.intelligenceIndex))),
        ...(effCoding !== null ? { codingScore: effCoding } : {}),
        ...(effReasoning !== null ? { reasoningScore: effReasoning } : {}),
        ...(item.intelligenceIndexCostPerTask !== null && item.intelligenceIndexCostPerTask >= 0
          ? { taskCostUsd: item.intelligenceIndexCostPerTask }
          : {}),
        ...(effTimeMin !== null ? { avgTimePerTaskMin: effTimeMin } : {}),
        reasoningTokenMultiplier: multDefault,
        isScoreConfirmed: true,
      });
    }
    if (effortMap.size > 0) {
      model.effortBenchmarks = [...effortMap.values()];
    }

    const repTimeMin = toTimeMinutes(rep.intelligenceIndexTimePerTask);
    model.openWeights = rep.isOpenWeights;
    model.empiricalProfile = {
      source: 'artificial-analysis',
      taskCostUsd: rep.intelligenceIndexCostPerTask,
      outputTokensPerTask: null,
      outputSpeedTps: rep.outputSpeed !== null ? round1(rep.outputSpeed) : null,
      timeToFirstAnswerTokenSec: rep.timeToFirstAnswerToken !== null ? Math.round(rep.timeToFirstAnswerToken * 10) / 10 : null,
      ...(repTimeMin !== null ? { avgTimePerTaskMin: repTimeMin } : {}),
      ...(rep.price1mInputTokens !== null && rep.price1mInputTokens >= 0 ? { aaInputPer1M: rep.price1mInputTokens } : {}),
      ...(rep.cacheHitPrice !== null && rep.cacheHitPrice >= 0 ? { aaCachedInputPer1M: rep.cacheHitPrice } : {}),
      ...(rep.price1mOutputTokens !== null && rep.price1mOutputTokens >= 0 ? { aaOutputPer1M: rep.price1mOutputTokens } : {}),
      measuredAt: nowIso,
      sourceUrl: AA_LEADERBOARD_URL,
    };
    matched++;
  }

  if (!dryRun) {
    writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`, 'utf8');
  }
  console.log(
    `[sync-aa] entries=${aaEntries.length} releases=${bySlug.size} matched=${matched} clearedNonAa=${clearedNonAa} dryRun=${dryRun}`
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
