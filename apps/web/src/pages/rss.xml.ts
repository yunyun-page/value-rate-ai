import type { APIRoute } from 'astro';
import { buildRssXml, xmlResponse } from '../lib/machine-readable';

export const GET: APIRoute = () => xmlResponse(buildRssXml(), 'application/rss+xml; charset=utf-8');
