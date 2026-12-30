import type { APIRoute } from 'astro';
import { buildHistoryPayload, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildHistoryPayload());
