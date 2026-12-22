import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://valuerate-ai.yunyun.page',
  output: 'static',
  integrations: [react()],
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' https://yunyun.page data:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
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
