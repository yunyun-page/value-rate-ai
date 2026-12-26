/**
 * Zero-dependency snapshot loader for ValueRate AI static JSON feeds.
 * Works in Node.js, Bun, Deno, browsers, and edge runtimes.
 * Local filesystem reads and disk caching dynamically import node:fs/promises
 * only when explicitly requested.
 */

import type {
  Briefing,
  ChangeEvent,
  ChangesData,
  Model,
  Plan,
  TaskPreset,
} from '../../../shared/types.js';

export const DEFAULT_BASE_URL = 'https://valuerate-ai.yunyun.page';
export const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;

export interface ApiEnvelope<T> {
  schemaVersion: string;
  generatedAt: string;
  latestVerifiedAt: string;
  data: T;
}

export interface ValueRateSnapshot {
  models: Model[];
  plans: Plan[];
  presets: TaskPreset[];
  metadata: {
    source: 'remote' | 'local';
    baseUrl?: string;
    snapshotDir?: string;
    fetchedAt: string;
    latestVerifiedAt: string | null;
    schemaVersion: string | null;
  };
}

export interface SnapshotLoaderOptions {
  /** Base URL for remote static API snapshots (default: https://valuerate-ai.yunyun.page). */
  baseUrl?: string;
  /** Local directory containing models.json, plans.json, and presets.json or task-presets.json. */
  snapshotDir?: string;
  /** Explicit local path to models.json (supports either ApiEnvelope or raw array). */
  modelsPath?: string;
  /** Explicit local path to plans.json (supports either ApiEnvelope or raw array). */
  plansPath?: string;
  /** Explicit local path to presets.json / task-presets.json (supports either ApiEnvelope or raw array). */
  presetsPath?: string;
  /** Optional directory for persistent JSON disk cache (Node.js / Bun / Deno). */
  cacheDir?: string;
  /** Cache TTL in milliseconds (default: 15 minutes). */
  cacheTtlMs?: number;
  /** Skip both memory and disk cache when true. */
  bypassCache?: boolean;
  /** Custom fetch implementation for testing or custom runtimes. */
  fetchImpl?: typeof fetch;
}

export interface ChangesLoaderOptions {
  /** Base URL for remote static API feeds (default: https://valuerate-ai.yunyun.page). */
  baseUrl?: string;
  /** Explicit local path to changes.json (ApiEnvelope<ChangesData>, ChangesData, or ChangeEvent[]). */
  changesPath?: string;
  /** Explicit local path to briefings.json (ApiEnvelope<Briefing[]> or Briefing[]) to derive changes from. */
  briefingsPath?: string;
  /** Optional directory for persistent JSON disk cache. */
  cacheDir?: string;
  /** Cache TTL in milliseconds (default: 15 minutes). */
  cacheTtlMs?: number;
  /** Skip cache when true. */
  bypassCache?: boolean;
  /** Custom fetch implementation. */
  fetchImpl?: typeof fetch;
}

interface CacheEntry {
  expiresAt: number;
  payload: unknown;
}

const memoryCache = new Map<string, CacheEntry>();

export function clearSnapshotMemoryCache(): void {
  memoryCache.clear();
}

function unwrapEnvelope<T>(raw: unknown): {
  data: T;
  latestVerifiedAt: string | null;
  schemaVersion: string | null;
} {
  if (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    'data' in raw
  ) {
    const env = raw as Partial<ApiEnvelope<T>>;
    return {
      data: env.data as T,
      latestVerifiedAt: typeof env.latestVerifiedAt === 'string' ? env.latestVerifiedAt : null,
      schemaVersion: typeof env.schemaVersion === 'string' ? env.schemaVersion : null,
    };
  }
  return {
    data: raw as T,
    latestVerifiedAt: null,
    schemaVersion: null,
  };
}

function cacheKeyToFilename(key: string): string {
  const safe = key.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 140);
  return `${safe}.json`;
}

async function readLocalJson(filePath: string): Promise<unknown> {
  const fs = await import('node:fs/promises');
  const text = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(text) as unknown;
}

async function readFirstExistingLocalJson(candidates: string[]): Promise<unknown> {
  const fs = await import('node:fs/promises');
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const text = await fs.readFile(candidate, 'utf-8');
      return JSON.parse(text) as unknown;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Could not read local snapshot file (tried: ${candidates.join(', ')}): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

async function readDiskCache(
  cacheDir: string,
  key: string,
  nowMs: number
): Promise<unknown | undefined> {
  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const filePath = path.join(cacheDir, cacheKeyToFilename(key));
    const raw = JSON.parse(await fs.readFile(filePath, 'utf-8')) as CacheEntry;
    if (typeof raw.expiresAt === 'number' && raw.expiresAt > nowMs) {
      return raw.payload;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function writeDiskCache(
  cacheDir: string,
  key: string,
  entry: CacheEntry
): Promise<void> {
  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    await fs.mkdir(cacheDir, { recursive: true });
    const filePath = path.join(cacheDir, cacheKeyToFilename(key));
    await fs.writeFile(filePath, JSON.stringify(entry), 'utf-8');
  } catch {
    // Disk cache is best-effort; ignore write errors in read-only environments.
  }
}

export async function fetchJsonWithCache<T = unknown>(
  url: string,
  options: {
    cacheDir?: string;
    cacheTtlMs?: number;
    bypassCache?: boolean;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<T> {
  const ttlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const nowMs = Date.now();

  if (!options.bypassCache && ttlMs > 0) {
    const mem = memoryCache.get(url);
    if (mem && mem.expiresAt > nowMs) {
      return mem.payload as T;
    }
    if (options.cacheDir) {
      const disk = await readDiskCache(options.cacheDir, url, nowMs);
      if (disk !== undefined) {
        memoryCache.set(url, { expiresAt: nowMs + ttlMs, payload: disk });
        return disk as T;
      }
    }
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new Error('Global fetch is unavailable; pass fetchImpl or load from local files.');
  }

  const res = await doFetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const payload = (await res.json()) as T;

  if (ttlMs > 0) {
    const entry: CacheEntry = { expiresAt: nowMs + ttlMs, payload };
    memoryCache.set(url, entry);
    if (options.cacheDir) {
      await writeDiskCache(options.cacheDir, url, entry);
    }
  }

  return payload;
}

function latestTimestamp(timestamps: Array<string | null | undefined>): string | null {
  const valid = timestamps.filter((t): t is string => typeof t === 'string' && t.length > 0).sort();
  return valid.at(-1) ?? null;
}

/**
 * Loads models, plans, and task presets either from local JSON files (offline)
 * or from the static `/api/v1/{models,plans,presets}.json` endpoints with caching.
 */
export async function loadSnapshot(
  options: SnapshotLoaderOptions = {}
): Promise<ValueRateSnapshot> {
  const fetchedAt = new Date().toISOString();
  const useLocal = Boolean(
    options.snapshotDir || options.modelsPath || options.plansPath || options.presetsPath
  );

  if (useLocal) {
    const path = await import('node:path');
    const dir = options.snapshotDir;
    const resolveLocal = (explicit: string | undefined, fallbacks: string[]): string[] => {
      if (explicit) return [explicit];
      if (!dir) {
        throw new Error('snapshotDir is required when explicit file paths are omitted.');
      }
      return fallbacks.map((f) => path.join(dir, f));
    };

    const [modelsRaw, plansRaw, presetsRaw] = await Promise.all([
      readFirstExistingLocalJson(resolveLocal(options.modelsPath, ['models.json'])),
      readFirstExistingLocalJson(resolveLocal(options.plansPath, ['plans.json'])),
      readFirstExistingLocalJson(
        resolveLocal(options.presetsPath, ['presets.json', 'task-presets.json'])
      ),
    ]);

    const modelsEnv = unwrapEnvelope<Model[]>(modelsRaw);
    const plansEnv = unwrapEnvelope<Plan[]>(plansRaw);
    const presetsEnv = unwrapEnvelope<TaskPreset[]>(presetsRaw);

    return {
      models: modelsEnv.data,
      plans: plansEnv.data,
      presets: presetsEnv.data,
      metadata: {
        source: 'local',
        snapshotDir: options.snapshotDir,
        fetchedAt,
        latestVerifiedAt: latestTimestamp([
          modelsEnv.latestVerifiedAt,
          plansEnv.latestVerifiedAt,
          presetsEnv.latestVerifiedAt,
          ...modelsEnv.data.map((m) => m.lastVerifiedAt),
          ...plansEnv.data.map((p) => p.lastVerifiedAt),
        ]),
        schemaVersion: modelsEnv.schemaVersion ?? plansEnv.schemaVersion ?? presetsEnv.schemaVersion,
      },
    };
  }

  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const fetchOpts = {
    cacheDir: options.cacheDir,
    cacheTtlMs: options.cacheTtlMs,
    bypassCache: options.bypassCache,
    fetchImpl: options.fetchImpl,
  };

  const [modelsRaw, plansRaw, presetsRaw] = await Promise.all([
    fetchJsonWithCache(`${baseUrl}/api/v1/models.json`, fetchOpts),
    fetchJsonWithCache(`${baseUrl}/api/v1/plans.json`, fetchOpts),
    fetchJsonWithCache(`${baseUrl}/api/v1/presets.json`, fetchOpts),
  ]);

  const modelsEnv = unwrapEnvelope<Model[]>(modelsRaw);
  const plansEnv = unwrapEnvelope<Plan[]>(plansRaw);
  const presetsEnv = unwrapEnvelope<TaskPreset[]>(presetsRaw);

  return {
    models: modelsEnv.data,
    plans: plansEnv.data,
    presets: presetsEnv.data,
    metadata: {
      source: 'remote',
      baseUrl,
      fetchedAt,
      latestVerifiedAt: latestTimestamp([
        modelsEnv.latestVerifiedAt,
        plansEnv.latestVerifiedAt,
        presetsEnv.latestVerifiedAt,
      ]),
      schemaVersion: modelsEnv.schemaVersion ?? plansEnv.schemaVersion ?? presetsEnv.schemaVersion,
    },
  };
}

function briefingsToChangeEvents(briefings: Briefing[]): ChangeEvent[] {
  return [...briefings]
    .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
    .filter(
      (b) =>
        b.type === 'price-drop' ||
        b.type === 'price-increase' ||
        (b.metricsDelta?.priceChanges && b.metricsDelta.priceChanges.length > 0) ||
        (b.metricsDelta?.presetImpacts && b.metricsDelta.presetImpacts.length > 0)
    )
    .map((b) => ({
      id: b.id,
      date: b.date,
      detectedAt: b.detectedAt,
      type: b.type,
      severity: b.severity,
      title: b.title,
      summary: b.summary,
      relatedModelIds: b.relatedModelIds,
      relatedPlanIds: b.relatedPlanIds,
      verifiedBy: b.verifiedBy,
      sourceUrls: b.sourceUrls,
      priceChanges: b.metricsDelta?.priceChanges ?? [],
      presetImpacts: b.metricsDelta?.presetImpacts ?? [],
    }));
}

/**
 * Loads structured pricing drift change events from `/api/v1/changes.json`,
 * a local `changes.json` file, or a local `briefings.json` file.
 */
export async function loadChangesFeed(
  options: ChangesLoaderOptions = {}
): Promise<{
  changes: ChangeEvent[];
  latestVerifiedAt: string | null;
  schemaVersion: string | null;
}> {
  if (options.briefingsPath) {
    const raw = await readLocalJson(options.briefingsPath);
    const env = unwrapEnvelope<Briefing[]>(raw);
    const changes = briefingsToChangeEvents(env.data);
    return {
      changes,
      latestVerifiedAt:
        env.latestVerifiedAt ?? latestTimestamp(changes.map((c) => c.detectedAt)),
      schemaVersion: env.schemaVersion,
    };
  }

  const raw = options.changesPath
    ? await readLocalJson(options.changesPath)
    : await fetchJsonWithCache(
        `${(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/api/v1/changes.json`,
        {
          cacheDir: options.cacheDir,
          cacheTtlMs: options.cacheTtlMs,
          bypassCache: options.bypassCache,
          fetchImpl: options.fetchImpl,
        }
      );

  const env = unwrapEnvelope<ChangesData | ChangeEvent[]>(raw);
  const changes = Array.isArray(env.data) ? env.data : env.data.changes;
  return {
    changes,
    latestVerifiedAt:
      env.latestVerifiedAt ?? latestTimestamp(changes.map((c) => c.detectedAt)),
    schemaVersion: env.schemaVersion,
  };
}
