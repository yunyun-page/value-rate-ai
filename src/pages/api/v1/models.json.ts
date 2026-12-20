import type { APIRoute } from 'astro';
import { buildModelsPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildModelsPayload());
