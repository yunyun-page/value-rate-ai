/**
 * ValueRate AI — 전 모델 실측 감사 (bulk factual audit)
 *
 * 목적: 시드 데이터의 수치가 실제 1차 공식 문서와 맞는지 일괄 대조한다.
 * 소스: 제조사 공식 가격 문서 (화이트리스트 도메인) + LLM 구조화 추출 (인용 검증 필수)
 *
 * --fix 시에도 문서에서 찾지 못한 모델은 건드리지 않고 unverified로만 보고한다.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  ModelsDatasetSchema,
  type Model,
} from '../shared/schema';
import { verifyEvidenceQuote } from '../shared/evidence';
import { GeminiClient } from './gemini-client';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface ModelAuditResult {
  modelId: string;
  name: string;
  foundIn: string[];
  mismatches: { field: string; ours: unknown; doc: unknown }[];
  verdict: 'ok' | 'mismatch' | 'not-found';
}

export interface DocCoverageEntry {
  url: string;
  ok: boolean;
  error?: string;
  checked: {
    modelId: string;
    verdict: 'ok' | 'mismatch' | 'not-in-doc' | 'unverified';
    ours: string | null;
    doc: string | null;
  }[];
}

export interface AuditReport {
  ranAt: string;
  fixApplied: boolean;
  sources: { url: string; ok: boolean; error?: string }[];
  docCoverage: DocCoverageEntry[];
  results: ModelAuditResult[];
  summary: { total: number; ok: number; mismatch: number; notFound: number };
}

/** 이름 정규화: "Meta: Muse Ember 1.1 (free)" / "Meta Muse Ember 1.1" → "muse ember 1 1" */
export function normalizeModelName(raw: string, providerHint?: string): string {
  let s = raw.toLowerCase();
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0 && colonIdx < 40) s = s.slice(colonIdx + 1);
  s = s.replace(/\(free\)/g, ' ').replace(/:free\b/g, ' ');
  if (providerHint) {
    const p = providerHint.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const trimmed = s.trim();
    if (p && trimmed.startsWith(p)) {
      s = trimmed.slice(p.length);
    } else if (p && trimmed.startsWith(`${p.split(' ')[0]} `)) {
      s = trimmed.slice(p.split(' ')[0].length);
    }
  }
  return s
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DocExtractionSchema = z.preprocess(
  (val) => (Array.isArray(val) ? { results: val } : val),
  z.object({
    results: z.array(
      z.object({
        modelId: z.string(),
        inputPer1M: z.number().min(0).nullable(),
        outputPer1M: z.number().min(0).nullable(),
        cachedInputPer1M: z.number().min(0).nullable(),
        evidenceQuote: z.string().nullable(),
      }).passthrough()
    ),
  })
);

/**
 * 문서 기반 감사: 제조사 공식 가격 문서에서 LLM 추출, 인용 검증 없이는 값을 인정하지 않는다.
 */
export const DOC_AUDIT_URLS = [
  'https://ai.google.dev/gemini-api/docs/pricing',
  'https://docs.z.ai',
  'https://api-docs.deepseek.com/quick_start/pricing',
  'https://qwen.ai',
  'https://platform.minimax.io/docs/pricing/overview',
  'https://docs.cohere.com',
  'https://cohere.com/pricing',
  'https://docs.mistral.ai',
  'https://mistral.ai/pricing',
  'https://www.anthropic.com/pricing',
  'https://platform.openai.com/docs/pricing',
];

const DOC_AUDIT_HOST_PROVIDERS: Record<string, string> = {
  'ai.google.dev': 'google',
  'docs.z.ai': 'zai',
  'api-docs.deepseek.com': 'deepseek',
  'qwen.ai': 'qwen',
  'platform.minimax.io': 'minimax',
  'docs.cohere.com': 'cohere',
  'cohere.com': 'cohere',
  'docs.mistral.ai': 'mistral',
  'mistral.ai': 'mistral',
  'www.anthropic.com': 'anthropic',
  'anthropic.com': 'anthropic',
  'platform.openai.com': 'openai',
  'openai.com': 'openai',
};

function normalizeProviderKey(provider: string): string {
  const normalized = provider.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (normalized === 'googledeepmind' || normalized === 'google') return 'google';
  if (normalized === 'zai') return 'zai';
  if (normalized === 'mistralai' || normalized === 'mistral') return 'mistral';
  return normalized;
}

export function filterModelsForAuditUrl(models: Model[], url: string): Model[] {
  let hostProvider: string | undefined;
  try {
    hostProvider = DOC_AUDIT_HOST_PROVIDERS[new URL(url).hostname.toLowerCase()];
  } catch {
    hostProvider = undefined;
  }
  return models.filter((m) => {
    if (m.sourceUrls.includes(url)) return true;
    if (!hostProvider) return false;
    return normalizeProviderKey(m.provider) === hostProvider;
  });
}

export interface VerifiedDocPricing {
  url: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
}

export async function runDocAudit(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  offline: boolean,
  geminiClient?: GeminiClient
): Promise<{
  docCoverage: DocCoverageEntry[];
  verifiedByModel: Map<string, VerifiedDocPricing[]>;
}> {
  const apiKey = ((process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY) ?? '').trim();
  const client = geminiClient ?? (apiKey ? new GeminiClient({ apiKey }) : null);

  const out: DocCoverageEntry[] = [];
  const verifiedByModel = new Map<string, VerifiedDocPricing[]>();
  for (const url of DOC_AUDIT_URLS) {
    const urlModels = filterModelsForAuditUrl(models, url);
    if (urlModels.length === 0) continue;
    const empty: DocCoverageEntry['checked'] = [];
    if (offline) {
      out.push({ url, ok: false, error: 'offline mode', checked: empty });
      continue;
    }
    if (!client) {
      out.push({ url, ok: false, error: 'LLM 미설정 — 문서 감사 생략 (GEMINI_API_KEY 필요)', checked: empty });
      continue;
    }

    let text = '';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = await fetchFn(url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'ValueRateAI-Audit/1.0' },
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .slice(0, 60000);
    } catch (err) {
      out.push({
        url,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        checked: empty,
      });
      continue;
    }

    try {
      const list = urlModels
        .map((m) => {
          return `- modelId=${m.id} apiModelId=${m.apiModelId} name=${m.name} ours=${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M} per 1M tokens`;
        })
        .join('\n');
      const prompt = [
        'You extract per-1M-token USD pricing from an official provider pricing document.',
        'Return ONLY JSON: {"results":[{"modelId":"...","inputPer1M":number|null,"outputPer1M":number|null,"cachedInputPer1M":number|null,"evidenceQuote":string|null}]}',
        'Use null for prices not explicitly stated for that model. Never guess or convert units into token prices.',
        'evidenceQuote must be a verbatim short quote from the document supporting the price.',
        `Document URL: ${url}`,
        'Models to check:',
        list,
        text,
      ].join('\n');
      const parsed = await client.generateJson('mid', prompt, DocExtractionSchema);
      if (!parsed.ok) {
        out.push({ url, ok: false, error: parsed.error, checked: empty });
        continue;
      }
      const byModel = new Map(parsed.data.results.map((r) => [r.modelId, r]));
      const checked = urlModels.map((m) => {
        const ours = `${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M}`;
        const doc = byModel.get(m.id);
        if (!doc) return { modelId: m.id, verdict: 'not-in-doc' as const, ours, doc: null };
        const docStr =
          doc.inputPer1M !== null || doc.outputPer1M !== null || doc.cachedInputPer1M !== null
            ? `$${doc.inputPer1M}/$${doc.cachedInputPer1M}/$${doc.outputPer1M}`
            : null;
        if (
          (doc.inputPer1M === null && doc.outputPer1M === null && doc.cachedInputPer1M === null) ||
          !verifyEvidenceQuote(text, doc.evidenceQuote)
        ) {
          return { modelId: m.id, verdict: 'unverified' as const, ours, doc: docStr };
        }
        const entry: VerifiedDocPricing = {
          url,
          inputPer1M: doc.inputPer1M,
          outputPer1M: doc.outputPer1M,
          cachedInputPer1M: doc.cachedInputPer1M,
        };
        const listForModel = verifiedByModel.get(m.id) ?? [];
        listForModel.push(entry);
        verifiedByModel.set(m.id, listForModel);
        const mismatch =
          (doc.inputPer1M !== null && (m.officialPricing.inputPer1M === null || Math.abs(m.officialPricing.inputPer1M - doc.inputPer1M) > 0.001)) ||
          (doc.outputPer1M !== null && (m.officialPricing.outputPer1M === null || Math.abs(m.officialPricing.outputPer1M - doc.outputPer1M) > 0.001)) ||
          (doc.cachedInputPer1M !== null && (m.officialPricing.cachedInputPer1M === null || Math.abs(m.officialPricing.cachedInputPer1M - doc.cachedInputPer1M) > 0.001));
        return { modelId: m.id, verdict: mismatch ? ('mismatch' as const) : ('ok' as const), ours, doc: docStr };
      });
      out.push({ url, ok: true, checked });
    } catch (err) {
      out.push({
        url,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        checked: empty,
      });
    }
  }
  return { docCoverage: out, verifiedByModel };
}

export interface RunAuditOptions {
  fix?: boolean;
  offline?: boolean;
  fetchFn?: FetchFn;
  now?: Date;
  models?: Model[];
  geminiClient?: GeminiClient;
  rootDir?: string;
  timeoutMs?: number;
}

export async function runAudit(options: RunAuditOptions = {}): Promise<{
  report: AuditReport;
  models: Model[];
}> {
  const fix = options.fix ?? false;
  const offline = options.offline ?? false;
  const fetchFn: FetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 30000;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rootDir = options.rootDir ?? process.cwd();

  const loadedModels: Model[] =
    options.models ??
    ModelsDatasetSchema.parse(JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8')));
  const models: Model[] = JSON.parse(JSON.stringify(loadedModels));
  const sources: AuditReport['sources'] = [];
  const results: ModelAuditResult[] = [];

  const { docCoverage, verifiedByModel } = await runDocAudit(
    models,
    fetchFn,
    timeoutMs,
    offline,
    options.geminiClient
  );
  for (const d of docCoverage) {
    sources.push({ url: d.url, ok: d.ok, error: d.error });
  }

  let fixedAny = false;
  for (const model of models) {
    const verifiedList = verifiedByModel.get(model.id) ?? [];
    const mismatches: ModelAuditResult['mismatches'] = [];
    if (verifiedList.length === 0) {
      results.push({
        modelId: model.id,
        name: model.name,
        foundIn: [],
        mismatches,
        verdict: 'not-found',
      });
      continue;
    }

    const chosen = verifiedList[0];
    const p = model.officialPricing;
    let modelChanged = false;
    const fields = ['inputPer1M', 'outputPer1M', 'cachedInputPer1M'] as const;
    for (const field of fields) {
      const docVal = chosen[field];
      const curVal = p[field];
      if (docVal === null) continue;
      if (curVal === null || Math.abs(curVal - docVal) > 0.001) {
        mismatches.push({ field, ours: curVal, doc: docVal });
        if (fix && !offline) {
          p[field] = docVal;
          modelChanged = true;
        }
      }
    }
    if (modelChanged) {
      model.lastVerifiedAt = nowIso;
      p.unitNote = '주간 공식 문서 감사 인용 검증 단가';
      fixedAny = true;
    }
    results.push({
      modelId: model.id,
      name: model.name,
      foundIn: verifiedList.map((v) => v.url),
      mismatches,
      verdict: mismatches.length > 0 ? 'mismatch' : 'ok',
    });
  }

  const report: AuditReport = {
    ranAt: nowIso,
    fixApplied: fix && fixedAny,
    sources,
    docCoverage,
    results,
    summary: {
      total: results.length,
      ok: results.filter((r) => r.verdict === 'ok').length,
      mismatch: results.filter((r) => r.verdict === 'mismatch').length,
      notFound: results.filter((r) => r.verdict === 'not-found').length,
    },
  };

  if (fix && !offline && fixedAny) {
    ModelsDatasetSchema.parse(models);
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
  }
  if (!fix || report.summary.mismatch + report.summary.notFound > 0) {
    mkdirSync(resolve(rootDir, 'reports'), { recursive: true });
    writeFileSync(
      resolve(rootDir, 'reports/audit-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf-8'
    );
  }

  return { report, models };
}

const isMain =
  process.argv[1]?.endsWith('audit.ts') || process.argv[1]?.endsWith('audit.js');

if (isMain) {
  const args = process.argv.slice(2);
  const fix = args.includes('--fix');
  const offline = args.includes('--offline');
  const { report } = await runAudit({ fix, offline });
  console.log(JSON.stringify(report, null, 2));
}
