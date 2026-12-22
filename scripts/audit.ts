/**
 * ValueRate AI — 전 모델·구독 요금제 실측 감사 (bulk factual audit)
 *
 * 목적: 시드 데이터(모델 단가·컨텍스트·최대출력 및 구독 요금제)가 실제 1차 공식 문서와 맞는지 일괄 대조한다.
 * 소스: 제조사·벤더별 큐레이션 공식 문서 레지스트리(1st-Party 화이트리스트) + LLM 구조화 추출 (인용 검증 필수)
 *
 * --fix 시에도 문서에서 찾지 못한 레코드와 다중 URL 충돌 필드는 건드리지 않고 리포트에만 남긴다.
 * 확인 일치(ok) 또는 정정 적용된 레코드는 lastVerifiedAt을 갱신한다.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  ModelsDatasetSchema,
  NativePricingUnitSchema,
  OveragePolicySchema,
  PlanDocExtractionSchema,
  PlansDatasetSchema,
  isFirstPartyUrl,
  type Model,
  type NativePricingUnit,
  type OveragePolicy,
  type Plan,
} from '../shared/schema';
import {
  MODEL_AUDIT_REGISTRY,
  PLAN_AUDIT_REGISTRY,
  normalizeProviderKey,
} from '../shared/audit-registry';
import { createEvidenceQuoteVerifier } from '../shared/evidence';
import { normalizeHtmlToText, readBoundedResponseText } from '../shared/html';
import { filterOwnedModelsForUrl, isModelOwnedByUrl } from '../shared/ownership';
import { expectedNativeUnitForModality } from '../shared/pricing';
import { buildFirstPartyDocProvenance } from '../shared/provenance';
import { firstPartyHostPolicy, safeFetch } from '../shared/safe-fetch';
import { DEFAULT_HTTP_CONCURRENCY, mapWithConcurrency } from './concurrency';
import { GeminiClient } from './gemini-client';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface AuditFieldConflict {
  field: string;
  values: { url: string; value: unknown }[];
}

export interface ModelAuditResult {
  modelId: string;
  name: string;
  foundIn: string[];
  mismatches: { field: string; ours: unknown; doc: unknown }[];
  conflicts: AuditFieldConflict[];
  verdict: 'ok' | 'mismatch' | 'conflict' | 'not-found';
}

export interface PlanAuditResult {
  planId: string;
  vendor: string;
  name: string;
  foundIn: string[];
  mismatches: { field: string; ours: unknown; doc: unknown }[];
  conflicts: AuditFieldConflict[];
  notes?: string[];
  verdict: 'ok' | 'mismatch' | 'conflict' | 'not-found';
}

export interface DocCoverageEntry {
  url: string;
  provider?: string;
  ok: boolean;
  error?: string;
  ignoredUnownedModelIds?: string[];
  checked: {
    modelId: string;
    verdict: 'ok' | 'mismatch' | 'not-in-doc' | 'unverified';
    ours: string | null;
    doc: string | null;
  }[];
}

export interface PlanDocCoverageEntry {
  url: string;
  vendor: string;
  ok: boolean;
  error?: string;
  checked: {
    planId: string;
    verdict: 'ok' | 'mismatch' | 'not-in-doc' | 'unverified';
    ours: string | null;
    doc: string | null;
  }[];
}

export interface AuditSummary {
  total: number;
  ok: number;
  mismatch: number;
  conflict: number;
  notFound: number;
}

export interface AuditReport {
  ranAt: string;
  fixApplied: boolean;
  sources: { url: string; ok: boolean; error?: string }[];
  docCoverage: DocCoverageEntry[];
  planDocCoverage: PlanDocCoverageEntry[];
  results: ModelAuditResult[];
  planResults: PlanAuditResult[];
  summary: AuditSummary;
  planSummary: AuditSummary;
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
      z
        .object({
          modelId: z.string(),
          inputPer1M: z.number().min(0).nullable(),
          outputPer1M: z.number().min(0).nullable(),
          cachedInputPer1M: z.number().min(0).nullable(),
          contextWindow: z.number().int().positive().nullable().optional().default(null),
          maxOutputTokens: z.number().int().positive().nullable().optional().default(null),
          nativePricingUnit: NativePricingUnitSchema.nullable().optional(),
          nativePricingRateUsd: z.number().min(0).nullable().optional(),
          nativePricingTierQualifier: z.string().nullable().optional(),
          evidenceQuote: z.string().nullable(),
        })
        .passthrough()
    ),
  })
);

const PlanAuditExtractionSchema = z.preprocess(
  (val) => (Array.isArray(val) ? { results: val } : val),
  z.object({
    results: z.array(
      PlanDocExtractionSchema.extend({
        planId: z.string(),
      }).passthrough()
    ),
  })
);

export interface VerifiedDocPricing {
  url: string;
  inputPer1M: number | null;
  outputPer1M: number | null;
  cachedInputPer1M: number | null;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  nativePricing?: {
    unit: NativePricingUnit;
    rateUsd: number;
    tierQualifier: string | null;
  } | null;
}

export interface VerifiedPlanDoc {
  url: string;
  monthlyPriceUsd: number | null;
  annualMonthlyPriceUsd: number | null;
  quotaSummary: string | null;
  overagePolicy: OveragePolicy | null;
  monthlyCreditAllowanceUsd: number | null;
  overageCreditMultiplier: number | null;
  isDeprecatedOrRetired: boolean;
}

async function fetchDocumentTextUncached(
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let html: string;
  try {
    const res = await safeFetch(url, {
      fetchFn,
      signal: controller.signal,
      headers: { 'User-Agent': 'ValueRateAI-Audit/1.0' },
      hostPolicy: firstPartyHostPolicy,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await readBoundedResponseText(res, undefined, controller.signal);
  } finally {
    clearTimeout(timer);
  }
  return normalizeHtmlToText(html, 60000);
}

async function fetchDocumentText(
  url: string,
  fetchFn: FetchFn,
  timeoutMs: number,
  docTextCache?: Map<string, Promise<string>>
): Promise<string> {
  if (!docTextCache) {
    return fetchDocumentTextUncached(url, fetchFn, timeoutMs);
  }
  const cached = docTextCache.get(url);
  if (cached) {
    return cached;
  }
  const inFlight = fetchDocumentTextUncached(url, fetchFn, timeoutMs);
  inFlight.catch(() => {});
  docTextCache.set(url, inFlight);
  return inFlight;
}

function resolveFieldAcrossUrls<T>(
  entries: { url: string; value: T | null }[],
  isEqual: (a: T, b: T) => boolean
):
  | { status: 'absent' }
  | { status: 'agreed'; value: T }
  | { status: 'conflict'; values: { url: string; value: T }[] } {
  const present = entries.filter((e): e is { url: string; value: T } => e.value !== null);
  if (present.length === 0) return { status: 'absent' };
  const first = present[0].value;
  for (let i = 1; i < present.length; i++) {
    if (!isEqual(first, present[i].value)) {
      return { status: 'conflict', values: present };
    }
  }
  return { status: 'agreed', value: first };
}

const isPriceEqual = (a: number, b: number): boolean => Math.abs(a - b) <= 0.001;
const isIntEqual = (a: number, b: number): boolean => a === b;
const isTextEqual = (a: string, b: string): boolean => a.trim() === b.trim();
const isBoolEqual = (a: boolean, b: boolean): boolean => a === b;

function parseOveragePolicy(raw: string | null): OveragePolicy | null {
  if (!raw) return null;
  const parsed = OveragePolicySchema.safeParse(raw.trim());
  return parsed.success ? parsed.data : null;
}

/**
 * 모델 문서 기반 감사: 제조사별 큐레이션 공식 문서에서 해당 제조사 모델만 스코핑하여 추출.
 * 인용 검증(verifyEvidenceQuote) 없이는 값을 인정하지 않는다.
 */
export async function runDocAudit(
  models: Model[],
  fetchFn: FetchFn,
  timeoutMs: number,
  offline: boolean,
  geminiClient?: GeminiClient,
  concurrency = DEFAULT_HTTP_CONCURRENCY,
  docTextCache?: Map<string, Promise<string>>
): Promise<{
  docCoverage: DocCoverageEntry[];
  verifiedByModel: Map<string, VerifiedDocPricing[]>;
}> {
  const apiKey = ((process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY) ?? '').trim();
  const client = geminiClient ?? (apiKey ? new GeminiClient({ apiKey }) : null);

  const modelsByProvider = new Map<string, Model[]>();
  for (const model of models) {
    const key = normalizeProviderKey(model.provider);
    const list = modelsByProvider.get(key) ?? [];
    list.push(model);
    modelsByProvider.set(key, list);
  }

  const out: DocCoverageEntry[] = [];
  const verifiedByModel = new Map<string, VerifiedDocPricing[]>();

  const tasks: Array<{ providerKey: string; url: string; scopedModels: Model[] }> = [];
  for (const [providerKey, urls] of Object.entries(MODEL_AUDIT_REGISTRY)) {
    const scopedModels = modelsByProvider.get(providerKey) ?? [];
    if (scopedModels.length === 0) continue;
    for (const url of urls) {
      tasks.push({ providerKey, url, scopedModels });
    }
  }

  type DocAuditTaskResult = {
    entry: DocCoverageEntry;
    verified: Array<{ modelId: string; pricing: VerifiedDocPricing }>;
  };

  const taskResults = await mapWithConcurrency<
    { providerKey: string; url: string; scopedModels: Model[] },
    DocAuditTaskResult
  >(tasks, concurrency, async ({ providerKey, url, scopedModels }) => {
    const empty: DocCoverageEntry['checked'] = [];
    if (offline) {
      return {
        entry: { url, provider: providerKey, ok: false, error: 'offline mode', checked: empty },
        verified: [],
      };
    }
    if (!client) {
      return {
        entry: {
          url,
          provider: providerKey,
          ok: false,
          error: 'LLM 미설정 — 문서 감사 생략 (GEMINI_API_KEY 필요)',
          checked: empty,
        },
        verified: [],
      };
    }

    let text = '';
    try {
      text = await fetchDocumentText(url, fetchFn, timeoutMs, docTextCache);
    } catch (err) {
      return {
        entry: {
          url,
          provider: providerKey,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          checked: empty,
        },
        verified: [],
      };
    }

    try {
      const list = scopedModels
        .map((m) => {
          if (m.modality !== 'text') {
            const np = m.officialPricing.nativePricing;
            const oursNative = np && np.rateUsd !== null ? `${np.rateUsd} ${np.unit}` : 'null';
            return `- modelId=${m.id} apiModelId=${m.apiModelId} name=${m.name} modality=${m.modality} expectedUnit=${expectedNativeUnitForModality(m.modality)} oursNative=${oursNative}`;
          }
          return `- modelId=${m.id} apiModelId=${m.apiModelId} name=${m.name} ours=${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M} per 1M tokens contextWindow=${m.contextWindow} maxOutputTokens=${m.maxOutputTokens}`;
        })
        .join('\n');
      const prompt = [
        'You extract per-1M-token USD pricing and token limits (for text models) or native unit pricing (for audio/image/video models) from an official provider pricing/specification document.',
        'Return ONLY JSON: {"results":[{"modelId":"...","inputPer1M":number|null,"outputPer1M":number|null,"cachedInputPer1M":number|null,"contextWindow":number|null,"maxOutputTokens":number|null,"nativePricingUnit":"per_audio_minute"|"per_image"|"per_video_second"|null,"nativePricingRateUsd":number|null,"nativePricingTierQualifier":string|null,"evidenceQuote":string|null}]}',
        'Use null for any price or token limit not explicitly stated for that model. Never guess or convert units into token prices.',
        'contextWindow and maxOutputTokens must be positive integers (exact token count, e.g. 128000 for 128K) or null.',
        'evidenceQuote must be a verbatim short quote from the document supporting the extracted values.',
        `Document URL: ${url}`,
        'Models to check:',
        list,
        text,
      ].join('\n');
      const parsed = await client.generateJson('mid', prompt, DocExtractionSchema);
      if (!parsed.ok) {
        return {
          entry: { url, provider: providerKey, ok: false, error: parsed.error, checked: empty },
          verified: [],
        };
      }
      const verifyQuote = createEvidenceQuoteVerifier(text);
      const ownedModelIds = new Set(scopedModels.map((m) => m.id));
      const ignoredUnownedModelIds: string[] = [];
      const byModel = new Map<string, (typeof parsed.data.results)[number]>();
      for (const r of parsed.data.results) {
        if (!ownedModelIds.has(r.modelId)) {
          if (!ignoredUnownedModelIds.includes(r.modelId)) {
            ignoredUnownedModelIds.push(r.modelId);
          }
          continue;
        }
        if (!byModel.has(r.modelId)) {
          byModel.set(r.modelId, r);
        }
      }
      const verified: Array<{ modelId: string; pricing: VerifiedDocPricing }> = [];
      const checked = scopedModels.map((m) => {
        const isNonText = m.modality !== 'text';
        const ours = isNonText
          ? m.officialPricing.nativePricing && m.officialPricing.nativePricing.rateUsd !== null
            ? `${m.officialPricing.nativePricing.rateUsd} ${m.officialPricing.nativePricing.unit}`
            : 'null'
          : `${m.officialPricing.inputPer1M}/${m.officialPricing.cachedInputPer1M}/${m.officialPricing.outputPer1M} ctx=${m.contextWindow} out=${m.maxOutputTokens}`;
        const doc = byModel.get(m.id);
        if (!doc) return { modelId: m.id, verdict: 'not-in-doc' as const, ours, doc: null };

        if (isNonText) {
          const expectedUnit = expectedNativeUnitForModality(m.modality);
          const hasNative =
            doc.nativePricingUnit === expectedUnit &&
            doc.nativePricingRateUsd !== null &&
            doc.nativePricingRateUsd !== undefined;
          const docStr = hasNative ? `${doc.nativePricingRateUsd} ${doc.nativePricingUnit}` : null;
          const changedNative =
            hasNative &&
            (!m.officialPricing.nativePricing ||
              m.officialPricing.nativePricing.rateUsd === null ||
              !isPriceEqual(m.officialPricing.nativePricing.rateUsd, doc.nativePricingRateUsd!));
          if (!hasNative || !verifyQuote(doc.evidenceQuote, changedNative ? [doc.nativePricingRateUsd!] : [])) {
            return { modelId: m.id, verdict: 'unverified' as const, ours, doc: docStr };
          }
          verified.push({
            modelId: m.id,
            pricing: {
              url,
              inputPer1M: null,
              outputPer1M: null,
              cachedInputPer1M: null,
              contextWindow: doc.contextWindow,
              maxOutputTokens: doc.maxOutputTokens,
              nativePricing: {
                unit: expectedUnit!,
                rateUsd: doc.nativePricingRateUsd!,
                tierQualifier: doc.nativePricingTierQualifier?.trim() || null,
              },
            },
          });
          return {
            modelId: m.id,
            verdict: changedNative ? ('mismatch' as const) : ('ok' as const),
            ours,
            doc: docStr,
          };
        }

        const hasAnyValue =
          doc.inputPer1M !== null ||
          doc.outputPer1M !== null ||
          doc.cachedInputPer1M !== null ||
          doc.contextWindow !== null ||
          doc.maxOutputTokens !== null;
        const docStr = hasAnyValue
          ? `${doc.inputPer1M}/${doc.cachedInputPer1M}/${doc.outputPer1M} ctx=${doc.contextWindow} out=${doc.maxOutputTokens}`
          : null;
        const expectedValues = [
          doc.inputPer1M !== null &&
          (m.officialPricing.inputPer1M === null ||
            !isPriceEqual(m.officialPricing.inputPer1M, doc.inputPer1M))
            ? doc.inputPer1M
            : null,
          doc.outputPer1M !== null &&
          (m.officialPricing.outputPer1M === null ||
            !isPriceEqual(m.officialPricing.outputPer1M, doc.outputPer1M))
            ? doc.outputPer1M
            : null,
          doc.cachedInputPer1M !== null &&
          (m.officialPricing.cachedInputPer1M === null ||
            !isPriceEqual(m.officialPricing.cachedInputPer1M, doc.cachedInputPer1M))
            ? doc.cachedInputPer1M
            : null,
          doc.contextWindow !== null && m.contextWindow !== doc.contextWindow
            ? doc.contextWindow
            : null,
          doc.maxOutputTokens !== null && m.maxOutputTokens !== doc.maxOutputTokens
            ? doc.maxOutputTokens
            : null,
        ];
        if (!hasAnyValue || !verifyQuote(doc.evidenceQuote, expectedValues)) {
          return { modelId: m.id, verdict: 'unverified' as const, ours, doc: docStr };
        }
        verified.push({
          modelId: m.id,
          pricing: {
            url,
            inputPer1M: doc.inputPer1M,
            outputPer1M: doc.outputPer1M,
            cachedInputPer1M: doc.cachedInputPer1M,
            contextWindow: doc.contextWindow,
            maxOutputTokens: doc.maxOutputTokens,
          },
        });
        const mismatch =
          (doc.inputPer1M !== null &&
            (m.officialPricing.inputPer1M === null ||
              !isPriceEqual(m.officialPricing.inputPer1M, doc.inputPer1M))) ||
          (doc.outputPer1M !== null &&
            (m.officialPricing.outputPer1M === null ||
              !isPriceEqual(m.officialPricing.outputPer1M, doc.outputPer1M))) ||
          (doc.cachedInputPer1M !== null &&
            (m.officialPricing.cachedInputPer1M === null ||
              !isPriceEqual(m.officialPricing.cachedInputPer1M, doc.cachedInputPer1M))) ||
          (doc.contextWindow !== null && m.contextWindow !== doc.contextWindow) ||
          (doc.maxOutputTokens !== null && m.maxOutputTokens !== doc.maxOutputTokens);
        return {
          modelId: m.id,
          verdict: mismatch ? ('mismatch' as const) : ('ok' as const),
          ours,
          doc: docStr,
        };
      });
      return {
        entry: {
          url,
          provider: providerKey,
          ok: true,
          ...(ignoredUnownedModelIds.length > 0 ? { ignoredUnownedModelIds } : {}),
          checked,
        },
        verified,
      };
    } catch (err) {
      return {
        entry: {
          url,
          provider: providerKey,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          checked: empty,
        },
        verified: [],
      };
    }
  });

  for (const r of taskResults) {
    out.push(r.entry);
    for (const v of r.verified) {
      const listForModel = verifiedByModel.get(v.modelId) ?? [];
      listForModel.push(v.pricing);
      verifiedByModel.set(v.modelId, listForModel);
    }
  }
  return { docCoverage: out, verifiedByModel };
}

/**
 * 구독 요금제 문서 기반 감사: 벤더별 큐레이션 공식 문서에서 해당 벤더 플랜만 스코핑하여 추출.
 * PlanDocExtractionSchema + 인용 검증(verifyEvidenceQuote) 필수.
 */
export async function runPlanDocAudit(
  plans: Plan[],
  fetchFn: FetchFn,
  timeoutMs: number,
  offline: boolean,
  geminiClient?: GeminiClient,
  concurrency = DEFAULT_HTTP_CONCURRENCY,
  docTextCache?: Map<string, Promise<string>>
): Promise<{
  planDocCoverage: PlanDocCoverageEntry[];
  verifiedByPlan: Map<string, VerifiedPlanDoc[]>;
}> {
  const apiKey = ((process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY) ?? '').trim();
  const client = geminiClient ?? (apiKey ? new GeminiClient({ apiKey }) : null);

  const plansByVendor = new Map<string, Plan[]>();
  for (const plan of plans) {
    const key = normalizeProviderKey(plan.vendor);
    const list = plansByVendor.get(key) ?? [];
    list.push(plan);
    plansByVendor.set(key, list);
  }

  const out: PlanDocCoverageEntry[] = [];
  const verifiedByPlan = new Map<string, VerifiedPlanDoc[]>();

  const tasks: Array<{ vendorKey: string; url: string; scopedPlans: Plan[] }> = [];
  for (const [vendorKey, urls] of Object.entries(PLAN_AUDIT_REGISTRY)) {
    const scopedPlans = plansByVendor.get(vendorKey) ?? [];
    if (scopedPlans.length === 0) continue;
    for (const url of urls) {
      tasks.push({ vendorKey, url, scopedPlans });
    }
  }

  type PlanAuditTaskResult = {
    entry: PlanDocCoverageEntry;
    verified: Array<{ planId: string; doc: VerifiedPlanDoc }>;
  };

  const taskResults = await mapWithConcurrency<
    { vendorKey: string; url: string; scopedPlans: Plan[] },
    PlanAuditTaskResult
  >(tasks, concurrency, async ({ vendorKey, url, scopedPlans }) => {
    const empty: PlanDocCoverageEntry['checked'] = [];
    if (offline) {
      return {
        entry: { url, vendor: vendorKey, ok: false, error: 'offline mode', checked: empty },
        verified: [],
      };
    }
    if (!client) {
      return {
        entry: {
          url,
          vendor: vendorKey,
          ok: false,
          error: 'LLM 미설정 — 플랜 문서 감사 생략 (GEMINI_API_KEY 필요)',
          checked: empty,
        },
        verified: [],
      };
    }

    let text = '';
    try {
      text = await fetchDocumentText(url, fetchFn, timeoutMs, docTextCache);
    } catch (err) {
      return {
        entry: {
          url,
          vendor: vendorKey,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          checked: empty,
        },
        verified: [],
      };
    }

    try {
      const list = scopedPlans
        .map((p) => {
          return `- planId=${p.id} name="${p.name}" priceTier=${p.priceTier} monthlyPriceUsd=${p.monthlyPriceUsd} annualMonthlyPriceUsd=${p.annualMonthlyPriceUsd} overagePolicy=${p.overagePolicy} monthlyCreditAllowanceUsd=${p.monthlyCreditAllowanceUsd} overageCreditMultiplier=${p.overageCreditMultiplier} status=${p.status} quotaSummary=${JSON.stringify(p.quotaSummary)}`;
        })
        .join('\n');
      const prompt = [
        'You extract subscription plan pricing, quota summary, overage policy, credit allowance, and retirement status from an official vendor pricing page.',
        'Return ONLY JSON: {"results":[{"planId":"...","monthlyPriceUsd":number|null,"annualMonthlyPriceUsd":number|null,"quotaSummary":string|null,"overagePolicy":"hard-cap"|"slow-queue"|"payg-api"|"topup-credits"|"unknown"|null,"monthlyCreditAllowanceUsd":number|null,"overageCreditMultiplier":number|null,"isDeprecatedOrRetired":boolean,"evidenceQuote":string|null}]}',
        'Return entries using ONLY the exact planId values listed below. Never assign paid prices to priceTier=free plans.',
        'Use null for any field not explicitly stated for that plan (never guess credit caps or multipliers). evidenceQuote must be a verbatim short quote from the document supporting the extracted values.',
        `Vendor: ${vendorKey}`,
        `Document URL: ${url}`,
        'Plans to check:',
        list,
        text,
      ].join('\n');
      const parsed = await client.generateJson('mid', prompt, PlanAuditExtractionSchema);
      if (!parsed.ok) {
        return {
          entry: { url, vendor: vendorKey, ok: false, error: parsed.error, checked: empty },
          verified: [],
        };
      }
      const verifyQuote = createEvidenceQuoteVerifier(text);
      const byPlan = new Map(parsed.data.results.map((r) => [r.planId, r]));
      const verified: Array<{ planId: string; doc: VerifiedPlanDoc }> = [];
      const checked = scopedPlans.map((p) => {
        const ours = `$${p.monthlyPriceUsd}/mo annual=$${p.annualMonthlyPriceUsd} overage=${p.overagePolicy} credit=$${p.monthlyCreditAllowanceUsd} mult=${p.overageCreditMultiplier} status=${p.status}`;
        const doc = byPlan.get(p.id);
        if (!doc) return { planId: p.id, verdict: 'not-in-doc' as const, ours, doc: null };
        const validOverage = parseOveragePolicy(doc.overagePolicy);
        const trimmedQuota =
          doc.quotaSummary !== null && doc.quotaSummary.trim().length > 0
            ? doc.quotaSummary.trim()
            : null;
        const monthlyCreditAllowanceUsd = doc.monthlyCreditAllowanceUsd ?? null;
        const overageCreditMultiplier = doc.overageCreditMultiplier ?? null;
        const hasAnyValue =
          doc.monthlyPriceUsd !== null ||
          doc.annualMonthlyPriceUsd !== null ||
          trimmedQuota !== null ||
          (validOverage !== null && validOverage !== 'unknown') ||
          monthlyCreditAllowanceUsd !== null ||
          overageCreditMultiplier !== null ||
          doc.isDeprecatedOrRetired;
        const docStr = hasAnyValue
          ? `$${doc.monthlyPriceUsd}/mo annual=$${doc.annualMonthlyPriceUsd} overage=${validOverage} credit=$${monthlyCreditAllowanceUsd} mult=${overageCreditMultiplier} retired=${doc.isDeprecatedOrRetired}`
          : null;
        const expectedValues = [
          doc.monthlyPriceUsd !== null && !isPriceEqual(p.monthlyPriceUsd, doc.monthlyPriceUsd)
            ? doc.monthlyPriceUsd
            : null,
          doc.annualMonthlyPriceUsd !== null &&
          (p.annualMonthlyPriceUsd === null ||
            !isPriceEqual(p.annualMonthlyPriceUsd, doc.annualMonthlyPriceUsd))
            ? doc.annualMonthlyPriceUsd
            : null,
          monthlyCreditAllowanceUsd !== null &&
          (p.monthlyCreditAllowanceUsd === null ||
            !isPriceEqual(p.monthlyCreditAllowanceUsd, monthlyCreditAllowanceUsd))
            ? monthlyCreditAllowanceUsd
            : null,
          overageCreditMultiplier !== null &&
          (p.overageCreditMultiplier === null ||
            !isPriceEqual(p.overageCreditMultiplier, overageCreditMultiplier))
            ? overageCreditMultiplier
            : null,
        ];
        if (!hasAnyValue || !verifyQuote(doc.evidenceQuote, expectedValues)) {
          return { planId: p.id, verdict: 'unverified' as const, ours, doc: docStr };
        }
        const entry: VerifiedPlanDoc = {
          url,
          monthlyPriceUsd: doc.monthlyPriceUsd,
          annualMonthlyPriceUsd: doc.annualMonthlyPriceUsd,
          quotaSummary: trimmedQuota,
          overagePolicy: validOverage,
          monthlyCreditAllowanceUsd,
          overageCreditMultiplier,
          isDeprecatedOrRetired: doc.isDeprecatedOrRetired,
        };
        verified.push({ planId: p.id, doc: entry });
        const structuredQuotaMismatch =
          (entry.overagePolicy !== null &&
            entry.overagePolicy !== 'unknown' &&
            p.overagePolicy !== entry.overagePolicy) ||
          (entry.monthlyCreditAllowanceUsd !== null &&
            (p.monthlyCreditAllowanceUsd === null ||
              !isPriceEqual(p.monthlyCreditAllowanceUsd, entry.monthlyCreditAllowanceUsd))) ||
          (entry.overageCreditMultiplier !== null &&
            (p.overageCreditMultiplier === null ||
              !isPriceEqual(p.overageCreditMultiplier, entry.overageCreditMultiplier)));
        const mismatch =
          (entry.monthlyPriceUsd !== null && !isPriceEqual(p.monthlyPriceUsd, entry.monthlyPriceUsd)) ||
          (entry.annualMonthlyPriceUsd !== null &&
            (p.annualMonthlyPriceUsd === null ||
              !isPriceEqual(p.annualMonthlyPriceUsd, entry.annualMonthlyPriceUsd))) ||
          structuredQuotaMismatch ||
          (entry.quotaSummary !== null &&
            (p.quotaSummary === null ||
              (structuredQuotaMismatch && !isTextEqual(p.quotaSummary, entry.quotaSummary)))) ||
          (entry.isDeprecatedOrRetired && p.status !== 'retired');
        return {
          planId: p.id,
          verdict: mismatch ? ('mismatch' as const) : ('ok' as const),
          ours,
          doc: docStr,
        };
      });
      return { entry: { url, vendor: vendorKey, ok: true, checked }, verified };
    } catch (err) {
      return {
        entry: {
          url,
          vendor: vendorKey,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          checked: empty,
        },
        verified: [],
      };
    }
  });

  for (const r of taskResults) {
    out.push(r.entry);
    for (const v of r.verified) {
      const listForPlan = verifiedByPlan.get(v.planId) ?? [];
      listForPlan.push(v.doc);
      verifiedByPlan.set(v.planId, listForPlan);
    }
  }

  return { planDocCoverage: out, verifiedByPlan };
}

export interface RunAuditOptions {
  fix?: boolean;
  offline?: boolean;
  fetchFn?: FetchFn;
  now?: Date;
  models?: Model[];
  plans?: Plan[];
  geminiClient?: GeminiClient;
  rootDir?: string;
  timeoutMs?: number;
  concurrency?: number;
}

export async function runAudit(options: RunAuditOptions = {}): Promise<{
  report: AuditReport;
  models: Model[];
  plans: Plan[];
}> {
  const fix = options.fix ?? false;
  const offline = options.offline ?? false;
  const fetchFn: FetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30000;
  const now = options.now ?? new Date();
  const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rootDir = options.rootDir ?? process.cwd();

  const loadedModels: Model[] =
    options.models ??
    ModelsDatasetSchema.parse(JSON.parse(readFileSync(resolve(rootDir, 'data/models.json'), 'utf-8')));
  const plansPath = resolve(rootDir, 'data/plans.json');
  const loadedPlans: Plan[] =
    options.plans ??
    (existsSync(plansPath)
      ? PlansDatasetSchema.parse(JSON.parse(readFileSync(plansPath, 'utf-8')))
      : []);

  const models: Model[] = JSON.parse(JSON.stringify(loadedModels));
  const plans: Plan[] = JSON.parse(JSON.stringify(loadedPlans));
  const sources: AuditReport['sources'] = [];
  const results: ModelAuditResult[] = [];
  const planResults: PlanAuditResult[] = [];

  const concurrency = options.concurrency ?? DEFAULT_HTTP_CONCURRENCY;
  const docTextCache = new Map<string, Promise<string>>();

  const [{ docCoverage, verifiedByModel }, { planDocCoverage, verifiedByPlan }] = await Promise.all([
    runDocAudit(models, fetchFn, timeoutMs, offline, options.geminiClient, concurrency, docTextCache),
    runPlanDocAudit(plans, fetchFn, timeoutMs, offline, options.geminiClient, concurrency, docTextCache),
  ]);
  for (const d of docCoverage) {
    sources.push({ url: d.url, ok: d.ok, error: d.error });
  }
  for (const d of planDocCoverage) {
    sources.push({ url: d.url, ok: d.ok, error: d.error });
  }

  let modelsModified = false;
  for (const model of models) {
    const verifiedList = (verifiedByModel.get(model.id) ?? []).filter((v) =>
      isModelOwnedByUrl(model, v.url, 'host')
    );
    const mismatches: ModelAuditResult['mismatches'] = [];
    const conflicts: AuditFieldConflict[] = [];
    if (verifiedList.length === 0) {
      results.push({
        modelId: model.id,
        name: model.name,
        foundIn: [],
        mismatches,
        conflicts,
        verdict: 'not-found',
      });
      continue;
    }

    const p = model.officialPricing;
    let modelChanged = false;
    let pricingChanged = false;
    let hasVerifiedDocPrice = false;
    let verifiedPricingUrl: string | null = null;

    if (model.modality !== 'text') {
      const nativeDoc = verifiedList.find((v) => v.nativePricing);
      if (nativeDoc?.nativePricing) {
        hasVerifiedDocPrice = true;
        verifiedPricingUrl = nativeDoc.url;
        const curNp = p.nativePricing ?? null;
        const docNp = nativeDoc.nativePricing;
        if (
          !curNp ||
          curNp.unit !== docNp.unit ||
          curNp.rateUsd === null ||
          !isPriceEqual(curNp.rateUsd, docNp.rateUsd)
        ) {
          mismatches.push({
            field: 'nativePricing',
            ours: curNp?.rateUsd ?? null,
            doc: docNp.rateUsd,
          });
          if (fix && !offline) {
            p.nativePricing = {
              unit: docNp.unit,
              rateUsd: docNp.rateUsd,
              tierQualifier: docNp.tierQualifier ?? curNp?.tierQualifier ?? null,
              sourceUrl: isFirstPartyUrl(nativeDoc.url) ? nativeDoc.url : (curNp?.sourceUrl ?? null),
            };
            modelChanged = true;
            pricingChanged = true;
          }
        }
      }
    } else {
      const pricingFields = ['inputPer1M', 'outputPer1M', 'cachedInputPer1M'] as const;
      for (const field of pricingFields) {
        const resolved = resolveFieldAcrossUrls(
          verifiedList.map((v) => ({ url: v.url, value: v[field] })),
          isPriceEqual
        );
        if (resolved.status === 'absent') continue;
        hasVerifiedDocPrice = true;
        if (!verifiedPricingUrl) {
          verifiedPricingUrl = verifiedList.find((v) => v[field] !== null)?.url ?? null;
        }
        if (resolved.status === 'conflict') {
          conflicts.push({ field, values: resolved.values });
          continue;
        }
        const docVal = resolved.value;
        const curVal = p[field];
        if (curVal === null || !isPriceEqual(curVal, docVal)) {
          mismatches.push({ field, ours: curVal, doc: docVal });
          if (fix && !offline) {
            p[field] = docVal;
            modelChanged = true;
            pricingChanged = true;
          }
        }
      }
    }
    const specFields = ['contextWindow', 'maxOutputTokens'] as const;
    for (const field of specFields) {
      const resolved = resolveFieldAcrossUrls(
        verifiedList.map((v) => ({ url: v.url, value: v[field] })),
        isIntEqual
      );
      if (resolved.status === 'absent') continue;
      if (resolved.status === 'conflict') {
        conflicts.push({ field, values: resolved.values });
        continue;
      }
      const docVal = resolved.value;
      const curVal = model[field];
      if (curVal !== docVal) {
        mismatches.push({ field, ours: curVal, doc: docVal });
        if (fix && !offline) {
          model[field] = docVal;
          modelChanged = true;
        }
      }
    }

    if (
      fix &&
      !offline &&
      hasVerifiedDocPrice &&
      verifiedPricingUrl &&
      conflicts.filter((c) => c.field === 'inputPer1M' || c.field === 'outputPer1M' || c.field === 'cachedInputPer1M').length === 0 &&
      (modelChanged ||
        model.pricingProvenance.tier !== 'first-party-doc' ||
        model.pricingProvenance.pricingSourceUrl !== verifiedPricingUrl)
    ) {
      model.pricingProvenance = buildFirstPartyDocProvenance(verifiedPricingUrl, nowIso);
      model.lastVerifiedAt = nowIso;
      p.unitNote = '주간 공식 문서 감사 인용 검증 단가';
      modelChanged = true;
    }

    const verdict: ModelAuditResult['verdict'] =
      conflicts.length > 0 ? 'conflict' : mismatches.length > 0 ? 'mismatch' : 'ok';

    if (fix && !offline) {
      if (pricingChanged) {
        p.unitNote = '주간 공식 문서 감사 인용 검증 단가';
      }
      if (modelChanged || verdict === 'ok') {
        model.lastVerifiedAt = nowIso;
        modelsModified = true;
      }
    }

    results.push({
      modelId: model.id,
      name: model.name,
      foundIn: verifiedList.map((v) => v.url),
      mismatches,
      conflicts,
      verdict,
    });
  }

  let plansModified = false;
  for (const plan of plans) {
    const verifiedList = verifiedByPlan.get(plan.id) ?? [];
    const mismatches: PlanAuditResult['mismatches'] = [];
    const conflicts: AuditFieldConflict[] = [];
    if (verifiedList.length === 0) {
      planResults.push({
        planId: plan.id,
        vendor: plan.vendor,
        name: plan.name,
        foundIn: [],
        mismatches,
        conflicts,
        verdict: 'not-found',
      });
      continue;
    }

    let planChanged = false;

    const monthlyResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.monthlyPriceUsd })),
      isPriceEqual
    );
    if (monthlyResolved.status === 'conflict') {
      conflicts.push({ field: 'monthlyPriceUsd', values: monthlyResolved.values });
    } else if (monthlyResolved.status === 'agreed') {
      const docVal = monthlyResolved.value;
      if (!isPriceEqual(plan.monthlyPriceUsd, docVal)) {
        mismatches.push({ field: 'monthlyPriceUsd', ours: plan.monthlyPriceUsd, doc: docVal });
        if (fix && !offline && !(plan.priceTier === 'free' && docVal !== 0)) {
          plan.monthlyPriceUsd = docVal;
          planChanged = true;
        }
      }
    }

    const annualResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.annualMonthlyPriceUsd })),
      isPriceEqual
    );
    if (annualResolved.status === 'conflict') {
      conflicts.push({ field: 'annualMonthlyPriceUsd', values: annualResolved.values });
    } else if (annualResolved.status === 'agreed') {
      const docVal = annualResolved.value;
      if (plan.annualMonthlyPriceUsd === null || !isPriceEqual(plan.annualMonthlyPriceUsd, docVal)) {
        mismatches.push({
          field: 'annualMonthlyPriceUsd',
          ours: plan.annualMonthlyPriceUsd,
          doc: docVal,
        });
        if (fix && !offline && !(plan.priceTier === 'free' && docVal !== 0)) {
          plan.annualMonthlyPriceUsd = docVal;
          planChanged = true;
        }
      }
    }

    const planNotes: string[] = [];
    let structuredQuotaChanged = false;

    const overageResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({
        url: v.url,
        value: v.overagePolicy !== null && v.overagePolicy !== 'unknown' ? v.overagePolicy : null,
      })),
      isTextEqual
    );
    if (overageResolved.status === 'conflict') {
      conflicts.push({ field: 'overagePolicy', values: overageResolved.values });
    } else if (overageResolved.status === 'agreed') {
      const docVal = overageResolved.value;
      if (plan.overagePolicy !== docVal) {
        mismatches.push({ field: 'overagePolicy', ours: plan.overagePolicy, doc: docVal });
        structuredQuotaChanged = true;
        if (fix && !offline) {
          plan.overagePolicy = docVal;
          planChanged = true;
        }
      }
    }

    const creditAllowanceResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.monthlyCreditAllowanceUsd })),
      isPriceEqual
    );
    if (creditAllowanceResolved.status === 'conflict') {
      conflicts.push({ field: 'monthlyCreditAllowanceUsd', values: creditAllowanceResolved.values });
    } else if (creditAllowanceResolved.status === 'agreed') {
      const docVal = creditAllowanceResolved.value;
      if (
        plan.monthlyCreditAllowanceUsd === null ||
        !isPriceEqual(plan.monthlyCreditAllowanceUsd, docVal)
      ) {
        mismatches.push({
          field: 'monthlyCreditAllowanceUsd',
          ours: plan.monthlyCreditAllowanceUsd,
          doc: docVal,
        });
        structuredQuotaChanged = true;
        if (fix && !offline) {
          if (plan.quotaType === 'undisclosed') {
            plan.quotaType = 'credits';
          }
          plan.monthlyCreditAllowanceUsd = docVal;
          planChanged = true;
        }
      }
    }

    const overageMultResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.overageCreditMultiplier })),
      isPriceEqual
    );
    if (overageMultResolved.status === 'conflict') {
      conflicts.push({ field: 'overageCreditMultiplier', values: overageMultResolved.values });
    } else if (overageMultResolved.status === 'agreed') {
      const docVal = overageMultResolved.value;
      if (
        plan.overageCreditMultiplier === null ||
        !isPriceEqual(plan.overageCreditMultiplier, docVal)
      ) {
        mismatches.push({
          field: 'overageCreditMultiplier',
          ours: plan.overageCreditMultiplier,
          doc: docVal,
        });
        structuredQuotaChanged = true;
        if (fix && !offline) {
          plan.overageCreditMultiplier = docVal;
          planChanged = true;
        }
      }
    }

    const quotaResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.quotaSummary })),
      isTextEqual
    );
    if (quotaResolved.status === 'conflict') {
      if (plan.quotaSummary === null || structuredQuotaChanged) {
        conflicts.push({ field: 'quotaSummary', values: quotaResolved.values });
      } else {
        planNotes.push(
          `quotaSummary 문구 차이 보존 (구조화 한도 변경 없음): ${plan.id} — 다중 URL 문구 차이 무시`
        );
      }
    } else if (quotaResolved.status === 'agreed') {
      const docVal = quotaResolved.value;
      if (plan.quotaSummary === null || !isTextEqual(plan.quotaSummary, docVal)) {
        if (plan.quotaSummary === null || structuredQuotaChanged) {
          mismatches.push({ field: 'quotaSummary', ours: plan.quotaSummary, doc: docVal });
          if (fix && !offline) {
            if (plan.quotaType === 'undisclosed') {
              plan.quotaType = /credit/i.test(docVal) ? 'credits' : 'rolling-window';
            }
            plan.quotaSummary = docVal;
            planChanged = true;
          }
        } else {
          planNotes.push(
            `quotaSummary 문구 차이 보존 (구조화 한도 변경 없음): ${plan.id} — 기존 유지, 문서="${docVal}"`
          );
        }
      }
    }

    const retiredResolved = resolveFieldAcrossUrls(
      verifiedList.map((v) => ({ url: v.url, value: v.isDeprecatedOrRetired })),
      isBoolEqual
    );
    if (retiredResolved.status === 'conflict') {
      conflicts.push({
        field: 'status',
        values: retiredResolved.values.map((v) => ({
          url: v.url,
          value: v.value ? 'retired' : 'active',
        })),
      });
    } else if (retiredResolved.status === 'agreed' && retiredResolved.value) {
      if (plan.status !== 'retired') {
        mismatches.push({ field: 'status', ours: plan.status, doc: 'retired' });
        if (fix && !offline) {
          plan.status = 'retired';
          plan.cautionReason = plan.cautionReason ?? '주간 공식 문서 감사 단종 확인';
          planChanged = true;
        }
      }
    }

    const verdict: PlanAuditResult['verdict'] =
      conflicts.length > 0 ? 'conflict' : mismatches.length > 0 ? 'mismatch' : 'ok';

    if (fix && !offline && (planChanged || verdict === 'ok')) {
      plan.lastVerifiedAt = nowIso;
      plansModified = true;
    }

    planResults.push({
      planId: plan.id,
      vendor: plan.vendor,
      name: plan.name,
      foundIn: verifiedList.map((v) => v.url),
      mismatches,
      conflicts,
      ...(planNotes.length > 0 ? { notes: planNotes } : {}),
      verdict,
    });
  }

  const fixedAny = modelsModified || plansModified;
  const report: AuditReport = {
    ranAt: nowIso,
    fixApplied: fix && !offline && fixedAny,
    sources,
    docCoverage,
    planDocCoverage,
    results,
    planResults,
    summary: {
      total: results.length,
      ok: results.filter((r) => r.verdict === 'ok').length,
      mismatch: results.filter((r) => r.verdict === 'mismatch').length,
      conflict: results.filter((r) => r.verdict === 'conflict').length,
      notFound: results.filter((r) => r.verdict === 'not-found').length,
    },
    planSummary: {
      total: planResults.length,
      ok: planResults.filter((r) => r.verdict === 'ok').length,
      mismatch: planResults.filter((r) => r.verdict === 'mismatch').length,
      conflict: planResults.filter((r) => r.verdict === 'conflict').length,
      notFound: planResults.filter((r) => r.verdict === 'not-found').length,
    },
  };

  if (fix && !offline && modelsModified) {
    ModelsDatasetSchema.parse(models);
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    writeFileSync(resolve(rootDir, 'data/models.json'), `${JSON.stringify(models, null, 2)}\n`, 'utf-8');
  }
  if (fix && !offline && plansModified && plans.length > 0) {
    PlansDatasetSchema.parse(plans);
    mkdirSync(resolve(rootDir, 'data'), { recursive: true });
    writeFileSync(resolve(rootDir, 'data/plans.json'), `${JSON.stringify(plans, null, 2)}\n`, 'utf-8');
  }
  const hasFindings =
    report.summary.mismatch +
      report.summary.conflict +
      report.summary.notFound +
      report.planSummary.mismatch +
      report.planSummary.conflict +
      report.planSummary.notFound >
    0;
  if (!fix || hasFindings) {
    mkdirSync(resolve(rootDir, 'reports'), { recursive: true });
    writeFileSync(
      resolve(rootDir, 'reports/audit-report.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf-8'
    );
  }

  return { report, models, plans };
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
