import { isFirstPartyUrl, type Model } from './schema';
import { getModelAuditUrlsForProvider } from './audit-registry';

export type OwnershipMatchMode = 'exact' | 'host' | 'provider';

/**
 * Multi-vendor hubs/aggregators that may appear in model.sourceUrls
 * (e.g. benchmark sources or model hubs) and must never grant
 * vendor-host ownership across unrelated providers.
 */
const SHARED_NON_VENDOR_DOMAINS = [
  'epoch.ai',
  'artificialanalysis.ai',
  'huggingface.co',
  'github.com',
] as const;

function isSharedNonVendorHost(host: string): boolean {
  return SHARED_NON_VENDOR_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

/**
 * Normalizes a first-party vendor URL to its canonical lowercase hostname
 * (stripping leading `www.`). Returns null for non-first-party URLs,
 * malformed URLs, or shared multi-vendor hub domains.
 */
export function canonicalizeVendorHost(rawUrl: string): string | null {
  if (!isFirstPartyUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || isSharedNonVendorHost(host)) return null;
    return host;
  } catch {
    return null;
  }
}

/**
 * Checks whether two canonical vendor hostnames belong to the same vendor
 * (exact host match or direct subdomain relationship such as
 * `docs.mistral.ai` and `mistral.ai`).
 */
export function hostsBelongToSameVendor(hostA: string, hostB: string): boolean {
  return (
    hostA === hostB ||
    hostA.endsWith(`.${hostB}`) ||
    hostB.endsWith(`.${hostA}`)
  );
}

/**
 * Returns true if the given model is owned by `url`.
 * - `exact`: `model.sourceUrls` must contain `url` verbatim.
 * - `host`: `model.sourceUrls` contains `url` verbatim OR shares a canonical
 *   first-party vendor hostname with `url` (e.g. `/docs/pricing` vs `/docs/models`).
 * - `provider`: `host` match OR `url` is a curated 1st-party URL in
 *   `MODEL_AUDIT_REGISTRY` for the model's normalized provider key.
 */
export function isModelOwnedByUrl(
  model: Pick<Model, 'sourceUrls'> & Partial<Pick<Model, 'provider'>>,
  url: string,
  mode: OwnershipMatchMode = 'exact'
): boolean {
  if (model.sourceUrls.includes(url)) return true;
  if (mode === 'exact') return false;

  if (
    mode === 'provider' &&
    model.provider &&
    getModelAuditUrlsForProvider(model.provider).includes(url)
  ) {
    return true;
  }

  const targetHost = canonicalizeVendorHost(url);
  if (!targetHost) return false;

  return model.sourceUrls.some((srcUrl) => {
    const srcHost = canonicalizeVendorHost(srcUrl);
    return srcHost !== null && hostsBelongToSameVendor(targetHost, srcHost);
  });
}

/**
 * Filters a list of models to only those owned by `url` under the requested mode.
 */
export function filterOwnedModelsForUrl<
  T extends Pick<Model, 'sourceUrls'> & Partial<Pick<Model, 'provider'>>
>(
  models: T[],
  url: string,
  mode: OwnershipMatchMode = 'exact'
): T[] {
  return models.filter((m) => isModelOwnedByUrl(m, url, mode));
}
