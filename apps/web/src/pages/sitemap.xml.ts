import type { APIRoute } from 'astro';
import { buildSitemapXml, xmlResponse } from '../lib/machine-readable';

export const GET: APIRoute = () => xmlResponse(buildSitemapXml());
