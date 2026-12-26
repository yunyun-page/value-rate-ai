import type { APIRoute } from 'astro';
import { buildIndexPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildIndexPayload());
