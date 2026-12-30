import type { APIRoute } from 'astro';
import { buildBriefingsPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildBriefingsPayload());
