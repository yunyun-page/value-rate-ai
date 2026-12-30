import type { APIRoute } from 'astro';
import fxJson from '../../../../../../data/fx.json';
import { createApiEnvelope, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => {
  return jsonResponse(createApiEnvelope(fxJson, fxJson.updatedAt));
};
