import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import { pretendardSubsetIntegration } from '../../scripts/pretendard-subset.ts';

// Note: Cloudflare's edge may inject a per-request inline `window.__CF$cv$params` script
// (challenge/JS-detection telemetry). Its payload changes per request, so it cannot be hashed
// into this static CSP; it is a platform-level exception rather than an app inline script.
const cspDirectives = [
  "default-src 'self'",
  "img-src 'self' https://yunyun.page data:",
  "font-src 'self'",
  // Cloudflare Web Analytics(zone auto_install) beacon 전송을 허용하되, connect-src는 반드시 하나만 둔다.
  "connect-src 'self' https://cloudflareinsights.com",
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
      scriptDirective: {
        resources: ["'self'", 'https://static.cloudflareinsights.com'],
      },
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
