import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import { pretendardSubsetIntegration } from '../../scripts/pretendard-subset.ts';

const cfAnalyticsToken = process.env.PUBLIC_CF_ANALYTICS_TOKEN ?? '';
const cspDirectives = [
  "default-src 'self'",
  "img-src 'self' https://yunyun.page data:",
  "font-src 'self'",
  // CSP는 동일 디렉티브 중복 시 첫 번째만 적용하므로 connect-src는 반드시 하나만 둔다.
  cfAnalyticsToken ? "connect-src 'self' https://cloudflareinsights.com" : "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
];

export default defineConfig({
  site: 'https://valuerate-ai.yunyun.page',
  output: 'static',
  outDir: '../../dist',
  integrations: [react(), pretendardSubsetIntegration()],
  security: {
    csp: {
      directives: cspDirectives,
      styleDirective: {
        resources: ["'self'", "'unsafe-inline'"],
      },
    },
  },
  vite: {
    ...(process.env.ASTRO_TEST_VITE_CACHE_DIR ? { cacheDir: process.env.ASTRO_TEST_VITE_CACHE_DIR } : {}),
    plugins: [tailwindcss()],
    build: {
      assetsInlineLimit: (filePath) => {
        if (/\.(woff2?|ttf|otf|eot)$/i.test(filePath)) return false;
        return undefined;
      },
    },
  },
});
