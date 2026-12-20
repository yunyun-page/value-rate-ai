import type { APIRoute } from 'astro';
import { buildRankingsPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildRankingsPayload());
