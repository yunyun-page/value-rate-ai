import type { APIRoute } from 'astro';
import { buildLlmsTxt, textResponse } from '../lib/machine-readable';

export const GET: APIRoute = () => textResponse(buildLlmsTxt());
