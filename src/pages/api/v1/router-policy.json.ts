import type { APIRoute } from 'astro';
import { buildRouterPolicyPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildRouterPolicyPayload());
