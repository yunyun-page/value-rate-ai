import type { APIRoute } from 'astro';
import { BUILD_ID } from '../lib/build-id';

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ buildId: BUILD_ID }), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
