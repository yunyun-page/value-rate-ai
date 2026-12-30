import type { APIRoute } from 'astro';
import { SITE_URL, textResponse } from '../lib/machine-readable';

export const GET: APIRoute = () =>
  textResponse(['User-agent: *', 'Allow: /', `Sitemap: ${SITE_URL}/sitemap.xml`, ''].join('\n'));
