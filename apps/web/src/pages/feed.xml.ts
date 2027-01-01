import type { APIRoute } from 'astro';
import { buildAtomFeedXml, xmlResponse } from '../lib/machine-readable';

export const GET: APIRoute = () => xmlResponse(buildAtomFeedXml(), 'application/atom+xml; charset=utf-8');
