/**
 * aiplanpick.yunyun.page -> valuerate-ai.yunyun.page/plans/ HTTP 301 Permanent Redirect Worker.
 * Preserves all existing query parameters and normalizes legacy tab=best-tier to tab=best.
 */
export const TARGET_PLANS_URL = 'https://valuerate-ai.yunyun.page/plans/';

export function buildRedirectLocation(requestUrl: string): string {
  const src = new URL(requestUrl);
  const dest = new URL(TARGET_PLANS_URL);

  src.searchParams.forEach((value, key) => {
    if (key === 'tab' && value === 'best-tier') {
      dest.searchParams.set('tab', 'best');
    } else {
      dest.searchParams.set(key, value);
    }
  });

  return dest.toString();
}

export default {
  async fetch(request: Request): Promise<Response> {
    return Response.redirect(buildRedirectLocation(request.url), 301);
  },
};
