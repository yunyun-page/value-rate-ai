import type { APIRoute } from 'astro';
import { buildOpenApiDocument, jsonResponse } from '../../../lib/machine-readable';

export const GET: APIRoute = () => jsonResponse(buildOpenApiDocument());
