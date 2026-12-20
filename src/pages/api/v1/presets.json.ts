import type { APIRoute } from 'astro';
import { buildPresetsPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildPresetsPayload());
