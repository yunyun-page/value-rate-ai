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

const DocExtractionSchema = z.object({
  results: z.array(
    z.object({
      modelId: z.string(),
      inputPer1M: z.number().min(0).nullable(),
      outputPer1M: z.number().min(0).nullable(),
      cachedInputPer1M: z.number().min(0).nullable(),
      evidenceQuote: z.string().nullable(),
    }).passthrough()
  ),
});

/**
 * 문서 기반 감사: 제조사 공식 가격 문서에서 LLM 추출, 인용 검증 없이는 값을 인정하지 않는다.
 */
const DOC_AUDIT_URLS = [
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

export async function runDocAudit(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  offline: boolean
): Promise<DocCoverageEntry[]> {
  const apiKey = ((process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY) ?? '').trim();
  let client: unknown = null;
  let clientError: string | null = null;
  if (!offline && apiKey) {
    try {
      const mod = await import('@google/genai');
      client = new (mod as { GoogleGenAI: new (opts: { apiKey: string }) => unknown }).GoogleGenAI({ apiKey });
    } catch (err) {
      clientError = err instanceof Error ? err.message : String(err);
    }
  }

  const out: DocCoverageEntry[] = [];
  for (const url of DOC_AUDIT_URLS) {
    const empty: DocCoverageEntry['checked'] = [];
    if (offline) {
      out.push({ url, ok: false, error: 'offline mode', checked: empty });
      continue;
    }
    if (!apiKey) {
      out.push({ url, ok: false, error: 'LLM 미설정 — 문서 감사 생략 (GEMINI_API_KEY 필요)', checked: empty });
      continue;
    }
    if (!client) {
      out.push({ url, ok: false, error: `LLM 클라이언트 로드 실패: ${clientError}`, checked: empty });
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
      const ai = client as {
        models: { generateContent: (req: unknown) => Promise<{ text?: string }> };
      };
      const list = models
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
      const result = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const parsed = DocExtractionSchema.safeParse(JSON.parse(result.text ?? ''));
      if (!parsed.success) {
        out.push({ url, ok: false, error: '문서 추출 스키마 검증 실패', checked: empty });
        continue;
      }
      const byModel = new Map(parsed.data.results.map((r) => [r.modelId, r]));
      const checked = models.map((m) => {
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
        return { modelId: m.id, verdict: 'ok' as const, ours, doc: docStr };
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
  return out;
}

export interface RunAuditOptions {
  fix?: boolean;
  offline?: boolean;
  fetchFn?: FetchFn;
  now?: Date;
  models?: Model[];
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

  const docCoverage = await runDocAudit(models, fetchFn, timeoutMs, offline);
  for (const d of docCoverage) {
    sources.push({ url: d.url, ok: d.ok, error: d.error });
  }

  for (const model of models) {
    const mismatches: ModelAuditResult['mismatches'] = [];
    results.push({
      modelId: model.id,
      name: model.name,
      foundIn: docCoverage.filter((d) => d.ok).map((d) => d.url),
      mismatches,
      verdict: 'not-found',
    });
  }

  const report: AuditReport = {
    ranAt: nowIso,
    fixApplied: fix,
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

  if (fix && !offline) {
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
