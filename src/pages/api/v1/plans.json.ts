import type { APIRoute } from 'astro';
import { buildPlansPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildPlansPayload());
