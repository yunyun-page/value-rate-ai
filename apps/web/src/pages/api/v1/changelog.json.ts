import type { APIRoute } from 'astro';
import changelogJson from '../../../../../../data/changelog.json';
import { createApiEnvelope, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => {
  const entries = Array.isArray(changelogJson) ? changelogJson : [];
  const latest =
    entries
      .map((e) => (e && typeof e === 'object' && 'detectedAt' in e ? String((e as { detectedAt: unknown }).detectedAt) : ''))
      .filter(Boolean)
      .sort()
      .at(-1) ?? new Date().toISOString();
  return jsonResponse(createApiEnvelope({ entries }, latest));
};
