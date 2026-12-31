const BUILD_ID_GLOBAL = '__VR_BUILD_ID__';

function resolveBuildId(): string {
  const viteEnv = (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env;
  if (viteEnv?.DEV) {
    return 'dev';
  }

  const envSha =
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.VR_BUILD_ID ||
    '';
  if (envSha.trim()) {
    return envSha.trim().slice(0, 12);
  }

  const g = globalThis as typeof globalThis & { [BUILD_ID_GLOBAL]?: string };
  if (!g[BUILD_ID_GLOBAL]) {
    g[BUILD_ID_GLOBAL] = `local-${Date.now().toString(36)}`;
  }
  return g[BUILD_ID_GLOBAL];
}

export const BUILD_ID = resolveBuildId();
