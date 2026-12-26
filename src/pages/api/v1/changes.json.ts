import type { APIRoute } from 'astro';
import { buildChangesPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildChangesPayload());
