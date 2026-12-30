#!/usr/bin/env tsx
/**
 * dist/ 정적 산출물 내 머신 리더블 피드 존재 및 유효성 검사 스크립트.
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const REQUIRED_FEEDS = [
  'api/v1/openapi.json',
  'api/v1/index.json',
  'api/v1/models.json',
  'api/v1/plans.json',
  'api/v1/models.csv',
  'api/v1/plans.csv',
  'api/v1/changelog.json',
  'api/v1/fx.json',
  'llms.txt',
  'rss.xml',
  'feed.xml',
  'sitemap.xml',
];

function main() {
  const distDir = resolve(process.cwd(), process.argv[2] ?? 'dist');
  const missing: string[] = [];
  for (const rel of REQUIRED_FEEDS) {
    const full = resolve(distDir, rel);
    if (!existsSync(full) || statSync(full).size === 0) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    console.error(`[build-feeds] Missing or empty feeds in ${distDir}: ${missing.join(', ')}`);
    process.exit(1);
  }
  console.log(`[build-feeds] Verified ${REQUIRED_FEEDS.length} machine-readable feeds in ${distDir}.`);
}

main();
