import type { APIRoute } from 'astro';
import { buildCorrectionsPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildCorrectionsPayload());
