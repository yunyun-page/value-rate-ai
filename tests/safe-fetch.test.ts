import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_MAX_REDIRECTS,
  createDomainHostPolicy,
  createExactOriginPolicy,
  firstPartyHostPolicy,
  isBlockedHostname,
  isBlockedIpAddress,
  safeFetch,
  type FetchFn,
} from '../shared/safe-fetch.ts';
import {
  BriefingsDatasetSchema,
  ModelsDatasetSchema,
  PlansDatasetSchema,
  type Briefing,
  type Model,
  type Plan,
} from '../shared/schema.ts';
import { runSync } from '../scripts/sync.ts';
import { runAudit } from '../scripts/audit.ts';
import { GeminiClient } from '../scripts/gemini-client.ts';

const ROOT_DIR = resolve(process.cwd());

function loadFixtures(): { models: Model[]; plans: Plan[]; briefings: Briefing[] } {
  const models = ModelsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(ROOT_DIR, 'data/models.json'), 'utf-8'))
  );
  const plans = PlansDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(ROOT_DIR, 'data/plans.json'), 'utf-8'))
  );
  const briefings = BriefingsDatasetSchema.parse(
    JSON.parse(readFileSync(resolve(ROOT_DIR, 'data/briefings.json'), 'utf-8'))
  );
  return { models, plans, briefings };
}

describe('isBlockedIpAddress & isBlockedHostname', () => {
  it('blocks loopback, private, link-local, metadata, and IPv4-mapped IPv6 addresses', () => {
    const blockedIps = [
      '0.0.0.0',
      '0.1.2.3',
      '10.0.0.1',
      '10.255.255.254',
      '100.64.0.1',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '169.254.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.100',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '[::1]',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '[::ffff:7f00:1]',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '::ffff:10.0.0.1',
      '::ffff:192.168.1.1',
    ];
    for (const ip of blockedIps) {
      assert.equal(isBlockedIpAddress(ip), true, `Expected IP ${ip} to be blocked`);
    }

    const blockedHosts = [
      'localhost',
      'localhost.',
      'sub.localhost',
      'service.local',
      'metadata.google.internal',
      'metadata',
      '127.0.0.1',
      '169.254.169.254',
      '[::1]',
      '[::ffff:7f00:1]',
    ];
    for (const host of blockedHosts) {
      assert.equal(isBlockedHostname(host), true, `Expected host ${host} to be blocked`);
    }
  });

  it('allows public IP addresses and public hostnames', () => {
    const publicIps = ['1.1.1.1', '8.8.8.8', '172.15.255.255', '172.32.0.1', '2606:4700:4700::1111'];
    for (const ip of publicIps) {
      assert.equal(isBlockedIpAddress(ip), false, `Expected public IP ${ip} to be allowed`);
    }

    const publicHosts = ['openai.com', 'platform.openai.com', 'artificialanalysis.ai', 'epoch.ai'];
    for (const host of publicHosts) {
      assert.equal(isBlockedHostname(host), false, `Expected public host ${host} to be allowed`);
    }
  });
});

describe('safeFetch', () => {
  it('follows valid HTTPS allowlisted redirects with redirect: manual on every hop', async () => {
    const seen: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const fetchFn: FetchFn = async (url, init) => {
      seen.push({ url, redirect: init?.redirect });
      if (url === 'https://openai.com/pricing') {
        return new Response('', {
          status: 301,
          headers: { Location: '/api/pricing' },
        });
      }
      if (url === 'https://openai.com/api/pricing') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://platform.openai.com/docs/pricing' },
        });
      }
      if (url === 'https://platform.openai.com/docs/pricing') {
        return new Response('<html>Pricing OK</html>', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await safeFetch('https://openai.com/pricing', {
      fetchFn,
      hostPolicy: firstPartyHostPolicy,
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '<html>Pricing OK</html>');
    assert.deepEqual(seen, [
      { url: 'https://openai.com/pricing', redirect: 'manual' },
      { url: 'https://openai.com/api/pricing', redirect: 'manual' },
      { url: 'https://platform.openai.com/docs/pricing', redirect: 'manual' },
    ]);
  });

  it('rejects redirects to http://127.0.0.1 and http://169.254.169.254 without issuing follow-up requests', async () => {
    for (const badLocation of [
      'http://127.0.0.1:8080/internal',
      'https://127.0.0.1/internal',
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/secret',
      'https://[::ffff:127.0.0.1]/secret',
      'https://localhost/admin',
      'https://metadata.google.internal/computeMetadata/v1/',
    ]) {
      const requestedUrls: string[] = [];
      const fetchFn: FetchFn = async (url) => {
        requestedUrls.push(url);
        return new Response('', {
          status: 302,
          headers: { Location: badLocation },
        });
      };

      await assert.rejects(
        () =>
          safeFetch('https://openai.com/pricing', {
            fetchFn,
            hostPolicy: firstPartyHostPolicy,
          }),
        /Blocked/,
        `Expected redirect to ${badLocation} to be rejected`
      );
      assert.deepEqual(requestedUrls, ['https://openai.com/pricing']);
    }
  });

  it('allows official 301 redirects to developer.meta.com and claude.com under firstPartyHostPolicy', async () => {
    const seen: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      seen.push(url);
      if (url === 'https://www.llama.com/models/') {
        return new Response('', {
          status: 301,
          headers: { Location: 'https://developer.meta.com/ai/models/' },
        });
      }
      if (url === 'https://www.anthropic.com/pricing') {
        return new Response('', {
          status: 301,
          headers: { Location: 'https://claude.com/pricing' },
        });
      }
      if (url === 'https://developer.meta.com/ai/models/' || url === 'https://claude.com/pricing') {
        return new Response(`<html>${url}</html>`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const metaRes = await safeFetch('https://www.llama.com/models/', {
      fetchFn,
      hostPolicy: firstPartyHostPolicy,
    });
    assert.equal(metaRes.status, 200);
    assert.equal(await metaRes.text(), '<html>https://developer.meta.com/ai/models/</html>');

    const claudeRes = await safeFetch('https://www.anthropic.com/pricing', {
      fetchFn,
      hostPolicy: firstPartyHostPolicy,
    });
    assert.equal(claudeRes.status, 200);
    assert.equal(await claudeRes.text(), '<html>https://claude.com/pricing</html>');

    assert.deepEqual(seen, [
      'https://www.llama.com/models/',
      'https://developer.meta.com/ai/models/',
      'https://www.anthropic.com/pricing',
      'https://claude.com/pricing',
    ]);
  });

  it('still blocks redirects to non-allowlisted domains including bare meta.com', async () => {
    for (const badLocation of ['https://meta.com/pricing', 'https://evil.example/fake-pricing']) {
      const requestedUrls: string[] = [];
      const fetchFn: FetchFn = async (url) => {
        requestedUrls.push(url);
        return new Response('', {
          status: 301,
          headers: { Location: badLocation },
        });
      };
      await assert.rejects(
        () =>
          safeFetch('https://www.llama.com/models/', {
            fetchFn,
            hostPolicy: firstPartyHostPolicy,
          }),
        /host policy/
      );
      assert.deepEqual(requestedUrls, ['https://www.llama.com/models/']);
    }
  });

  it('rejects off-allowlist HTTPS redirects and enforces exact-origin policy for Artificial Analysis', async () => {
    const requestedUrls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      requestedUrls.push(url);
      if (url === 'https://openai.com/pricing') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://evil.example/fake-pricing' },
        });
      }
      if (url === 'https://artificialanalysis.ai/api/v2/language/models') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://cdn.artificialanalysis.ai/models' },
        });
      }
      return new Response('unexpected', { status: 200 });
    };

    await assert.rejects(
      () =>
        safeFetch('https://openai.com/pricing', {
          fetchFn,
          hostPolicy: firstPartyHostPolicy,
        }),
      /host policy/
    );

    await assert.rejects(
      () =>
        safeFetch('https://artificialanalysis.ai/api/v2/language/models', {
          fetchFn,
          hostPolicy: createExactOriginPolicy('https://artificialanalysis.ai'),
        }),
      /host policy/
    );

    assert.deepEqual(requestedUrls, [
      'https://openai.com/pricing',
      'https://artificialanalysis.ai/api/v2/language/models',
    ]);
  });

  it('enforces the 5-hop redirect limit', async () => {
    const makeHopFetch = (totalRedirects: number): FetchFn => {
      return async (url) => {
        const match = /\/hop\/(\d+)$/.exec(url);
        const current = match ? Number(match[1]) : 0;
        if (current < totalRedirects) {
          return new Response('', {
            status: 302,
            headers: { Location: `https://openai.com/hop/${current + 1}` },
          });
        }
        return new Response(`done-${current}`, { status: 200 });
      };
    };

    const okRes = await safeFetch('https://openai.com/hop/0', {
      fetchFn: makeHopFetch(DEFAULT_MAX_REDIRECTS),
      hostPolicy: firstPartyHostPolicy,
    });
    assert.equal(okRes.status, 200);
    assert.equal(await okRes.text(), `done-${DEFAULT_MAX_REDIRECTS}`);

    await assert.rejects(
      () =>
        safeFetch('https://openai.com/hop/0', {
          fetchFn: makeHopFetch(DEFAULT_MAX_REDIRECTS + 1),
          hostPolicy: firstPartyHostPolicy,
        }),
      /Too many redirects/
    );
  });

  it('strips x-api-key, Authorization, and Cookie on cross-origin redirects but keeps them on same-origin redirects', async () => {
    const receivedHeaders: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFn: FetchFn = async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      receivedHeaders.push({ url, headers });

      if (url === 'https://openai.com/start') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://openai.com/same-origin' },
        });
      }
      if (url === 'https://openai.com/same-origin') {
        return new Response('', {
          status: 307,
          headers: { Location: 'https://platform.openai.com/cross-origin' },
        });
      }
      return new Response('ok', { status: 200 });
    };

    const res = await safeFetch('https://openai.com/start', {
      fetchFn,
      hostPolicy: firstPartyHostPolicy,
      headers: {
        'User-Agent': 'ValueRateAI-Test/1.0',
        'x-api-key': 'secret-aa-key',
        Authorization: 'Bearer secret-token',
        Cookie: 'session=abc',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(receivedHeaders.length, 3);

    // Same-origin redirect retains credentials
    assert.equal(receivedHeaders[1].url, 'https://openai.com/same-origin');
    assert.equal(receivedHeaders[1].headers['x-api-key'], 'secret-aa-key');
    assert.equal(receivedHeaders[1].headers['Authorization'], 'Bearer secret-token');
    assert.equal(receivedHeaders[1].headers['Cookie'], 'session=abc');

    // Cross-origin redirect strips sensitive headers but retains User-Agent
    assert.equal(receivedHeaders[2].url, 'https://platform.openai.com/cross-origin');
    assert.equal(receivedHeaders[2].headers['User-Agent'], 'ValueRateAI-Test/1.0');
    assert.equal(receivedHeaders[2].headers['x-api-key'], undefined);
    assert.equal(receivedHeaders[2].headers['Authorization'], undefined);
    assert.equal(receivedHeaders[2].headers['Cookie'], undefined);
  });

  it('blocks hosts whose DNS resolution returns private or loopback IP addresses', async () => {
    let fetchCalled = false;
    const fetchFn: FetchFn = async () => {
      fetchCalled = true;
      return new Response('should-not-run', { status: 200 });
    };

    await assert.rejects(
      () =>
        safeFetch('https://openai.com/pricing', {
          fetchFn,
          hostPolicy: firstPartyHostPolicy,
          lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
        }),
      /Blocked DNS resolution/
    );
    assert.equal(fetchCalled, false);

    await assert.rejects(
      () =>
        safeFetch('https://openai.com/pricing', {
          fetchFn,
          hostPolicy: firstPartyHostPolicy,
          lookupFn: async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '::ffff:169.254.169.254', family: 6 },
          ],
        }),
      /Blocked DNS resolution/
    );
    assert.equal(fetchCalled, false);
  });

  it('enforces AbortController timeout across multi-hop redirect chains', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout exceeded')), 40);
    try {
      const fetchFn: FetchFn = async (url, init) => {
        await new Promise<void>((resolveDelay, rejectDelay) => {
          const t = setTimeout(resolveDelay, 30);
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              rejectDelay(init.signal?.reason ?? new Error('aborted'));
            },
            { once: true }
          );
        });
        const hop = url.endsWith('/1') ? 2 : 1;
        return new Response('', {
          status: 302,
          headers: { Location: `https://openai.com/slow/${hop}` },
        });
      };

      await assert.rejects(
        () =>
          safeFetch('https://openai.com/slow/0', {
            fetchFn,
            hostPolicy: createDomainHostPolicy(['openai.com']),
            signal: controller.signal,
          }),
        /timeout exceeded|aborted|AbortError/i
      );
    } finally {
      clearTimeout(timer);
    }
  });
});

describe('end-to-end SSRF redirect protection with local HTTP servers', () => {
  it('blocks 302 redirects to 127.0.0.1 across runSync and runAudit without forwarding x-api-key or leaking body to Gemini', async () => {
    const targetHits: Array<{ url: string; headers: Record<string, string | string[] | undefined> }> = [];
    const geminiPrompts: string[] = [];

    const targetServer = createServer((req, res) => {
      targetHits.push({ url: req.url ?? '', headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body>SSRF_SECRET_MARKER_127_0_0_1 $999/1M tokens</body></html>');
    });

    await new Promise<void>((resolveListen) => targetServer.listen(0, '127.0.0.1', resolveListen));
    const targetPort = (targetServer.address() as AddressInfo).port;

    const redirectorServer = createServer((req, res) => {
      const path = req.url ?? '/';
      res.writeHead(302, {
        Location: `http://127.0.0.1:${targetPort}/ssrf-marker${path}`,
      });
      res.end();
    });

    await new Promise<void>((resolveListen) => redirectorServer.listen(0, '127.0.0.1', resolveListen));
    const redirectorPort = (redirectorServer.address() as AddressInfo).port;

    const prevAaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    process.env.ARTIFICIAL_ANALYSIS_API_KEY = 'test-secret-aa-key-do-not-leak';
    const tempAuditDir = mkdtempSync(join(tmpdir(), 'valuerate-safe-fetch-audit-'));

    try {
      const { models, plans, briefings } = loadFixtures();
      const targetModel = models.find((m) => m.provider === 'OpenAI' && m.sourceUrls.length > 0)!;
      const modelDocUrl = targetModel.sourceUrls[0];
      const targetPlan = plans.find((p) => p.vendor === 'OpenAI' && p.sourceUrls.length > 0)!;
      const planDocUrl = targetPlan.sourceUrls[0];
      const AA_URL = 'https://artificialanalysis.ai/api/v2/language/models';

      const stubGemini = {
        generateJson: async (_tier: string, prompt: string) => {
          geminiPrompts.push(prompt);
          return { ok: true as const, data: { results: [] }, model: 'stub' };
        },
        getUsageSummary: () => ({
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedUsd: 0,
          byModel: {},
        }),
      } as unknown as GeminiClient;

      // 1. Verify runSync (fetchIsolated for AA_URL with x-api-key + fetchWithFingerprint for model/plan doc URLs)
      const syncResult = await runSync({
        dryRun: true,
        models: [structuredClone(targetModel)],
        plans: [structuredClone(targetPlan)],
        briefings: structuredClone(briefings),
        fingerprints: {},
        geminiClient: stubGemini,
        timeoutMs: 3000,
        fetchFn: async (url, init) => {
          if (url === AA_URL) {
            return fetch(`http://127.0.0.1:${redirectorPort}/sync-aa`, init);
          }
          if (url === modelDocUrl) {
            return fetch(`http://127.0.0.1:${redirectorPort}/sync-model-doc`, init);
          }
          if (url === planDocUrl) {
            return fetch(`http://127.0.0.1:${redirectorPort}/sync-plan-doc`, init);
          }
          return new Response('offline-stub', { status: 404 });
        },
      });

      assert.equal(targetHits.length, 0, 'Loopback target server must receive zero requests from runSync');
      assert.ok(
        syncResult.report.failures.some(
          (f) => f.source === 'tier1-artificialanalysis' && /Blocked/.test(f.error)
        ),
        'Expected Artificial Analysis redirect to be recorded as an isolated Blocked failure'
      );
      assert.ok(
        syncResult.report.failures.some(
          (f) => f.source === 'tier1-doc' && f.url === modelDocUrl && /Blocked/.test(f.error)
        ),
        'Expected Tier 1 doc redirect to be recorded as an isolated Blocked failure'
      );

      // 2. Verify runAudit (fetchDocumentText for runDocAudit and runPlanDocAudit)
      const auditResult = await runAudit({
        fix: false,
        offline: false,
        rootDir: tempAuditDir,
        models: [structuredClone(targetModel)],
        plans: [structuredClone(targetPlan)],
        geminiClient: stubGemini,
        timeoutMs: 3000,
        fetchFn: async (url, init) => {
          if (url.startsWith('https://')) {
            return fetch(`http://127.0.0.1:${redirectorPort}/audit-doc`, init);
          }
          return new Response('offline-stub', { status: 404 });
        },
      });

      assert.equal(targetHits.length, 0, 'Loopback target server must receive zero requests from runAudit');
      assert.ok(
        auditResult.report.docCoverage.length > 0 &&
          auditResult.report.docCoverage.every((entry) => !entry.ok && /Blocked/.test(entry.error ?? '')),
        'Expected runDocAudit entries to fail with Blocked error'
      );
      assert.ok(
        auditResult.report.planDocCoverage.length > 0 &&
          auditResult.report.planDocCoverage.every((entry) => !entry.ok && /Blocked/.test(entry.error ?? '')),
        'Expected runPlanDocAudit entries to fail with Blocked error'
      );
      assert.equal(
        geminiPrompts.some((p) => p.includes('SSRF_SECRET_MARKER_127_0_0_1')),
        false,
        'Redirected SSRF marker must never reach Gemini prompts'
      );
    } finally {
      if (prevAaKey === undefined) {
        delete process.env.ARTIFICIAL_ANALYSIS_API_KEY;
      } else {
        process.env.ARTIFICIAL_ANALYSIS_API_KEY = prevAaKey;
      }
      await new Promise<void>((resolveClose) => redirectorServer.close(() => resolveClose()));
      await new Promise<void>((resolveClose) => targetServer.close(() => resolveClose()));
      rmSync(tempAuditDir, { recursive: true, force: true });
    }
  });
});
