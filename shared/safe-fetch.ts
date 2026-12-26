/**
 * Shared manual-redirect safe-fetch helper for server-side ingestion scripts
 * (`scripts/sync.ts`, `scripts/audit.ts`).
 *
 * Enforces:
 * - `redirect: 'manual'` on every `fetchFn` call with a bounded redirect loop
 * - HTTPS-only protocol on initial URL and every redirect hop
 * - Blocking of loopback, private, link-local, metadata hostnames & IP literals
 *   (IPv4, IPv6, and IPv4-mapped IPv6), plus DNS resolution checks for live hosts
 * - Per-caller host/origin allowlist policy (`hostPolicy`)
 * - Stripping of sensitive headers (`authorization`, `proxy-authorization`,
 *   `x-api-key`, `cookie`) whenever a redirect changes origin
 * - Full `AbortSignal` propagation across DNS lookups and redirect hops
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import {
  Agent,
  fetch as undiciFetch,
  type RequestInit as UndiciRequestInit,
} from 'undici';
import { isFirstPartyUrl } from './schema';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type DnsRecord = { address: string; family: number };

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<DnsRecord>>;

export type HostPolicy = (url: URL) => boolean;

export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'cookie',
]);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
];

function createAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException(
    typeof signal.reason === 'string' ? signal.reason : 'The operation was aborted.',
    'AbortError'
  );
}

function stripBracketsAndZone(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }
  return s;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIpv4Octets(a: number, b: number, _c: number, _d: number): boolean {
  // 0.0.0.0/8 (current network / unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (RFC 6598 CGNAT / shared address space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const ip = stripBracketsAndZone(rawIp).toLowerCase();
  if (!ip.includes(':')) return null;

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        // Embedded dotted-quad IPv4 must be the final token
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(tok);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegmentList(doubleColonParts[0]);
  const tail = parseSegmentList(doubleColonParts[1]);
  if (!head || !tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/**
 * Returns true if `ip` is a loopback, private, link-local, metadata, unspecified,
 * multicast, or reserved IPv4/IPv6 (including IPv4-mapped IPv6) address.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = stripBracketsAndZone(rawIp);
  const ipVersion = isIP(ip);

  if (ipVersion === 4) {
    const octets = parseIpv4Octets(ip);
    return octets ? isBlockedIpv4Octets(octets[0], octets[1], octets[2], octets[3]) : true;
  }

  if (ipVersion === 6) {
    const groups = parseIpv6Groups(ip);
    if (!groups) return true;

    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

    // :: (unspecified) and ::1 (loopback)
    const firstSixZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    if (firstSixZero && g6 === 0 && (g7 === 0 || g7 === 1)) {
      return true;
    }

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isBlockedIpv4Octets((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
    }

    // IPv4-compatible IPv6 (::/96, deprecated)
    if (firstSixZero) {
      return isBlockedIpv4Octets((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
    }

    // NAT64 well-known prefix (64:ff9b::/96)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isBlockedIpv4Octets((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff);
    }

    // 6to4 (2002::/16) embedding IPv4 in g1:g2
    if (g0 === 0x2002) {
      return isBlockedIpv4Octets((g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff, g2 & 0xff);
    }

    // fc00::/7 (unique local IPv6)
    if ((g0 & 0xfe00) === 0xfc00) return true;

    // fe80::/10 (link-local IPv6)
    if ((g0 & 0xffc0) === 0xfe80) return true;

    // ff00::/8 (multicast)
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }

  return false;
}

/**
 * Returns true if `hostname` is a blocked local/internal/metadata hostname
 * or a blocked IPv4/IPv6 literal.
 */
export function isBlockedHostname(rawHostname: string): boolean {
  const cleaned = stripBracketsAndZone(rawHostname).toLowerCase().replace(/\.+$/, '');
  if (!cleaned) return true;
  if (BLOCKED_HOSTNAMES.has(cleaned)) return true;
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => cleaned.endsWith(suffix))) {
    return true;
  }
  if (isIP(cleaned) !== 0) {
    return isBlockedIpAddress(cleaned);
  }
  return false;
}

/**
 * First-party allowlist host policy backed by `isFirstPartyUrl`.
 */
export function firstPartyHostPolicy(url: URL): boolean {
  return isFirstPartyUrl(url.toString());
}

/**
 * Builds a host policy restricting HTTPS targets to approved domains.
 */
export function createDomainHostPolicy(
  allowedDomains: readonly string[],
  options: { allowSubdomains?: boolean } = {}
): HostPolicy {
  const allowSubdomains = options.allowSubdomains ?? true;
  const normalized = allowedDomains.map((d) => d.trim().toLowerCase().replace(/\.+$/, ''));
  return (url: URL): boolean => {
    if (url.protocol !== 'https:') return false;
    const host = stripBracketsAndZone(url.hostname).toLowerCase().replace(/\.+$/, '');
    return normalized.some(
      (domain) => host === domain || (allowSubdomains && host.endsWith(`.${domain}`))
    );
  };
}

/**
 * Builds a strict origin policy restricting targets to a single exact HTTPS origin.
 */
export function createExactOriginPolicy(allowedOrigin: string): HostPolicy {
  const expected = new URL(allowedOrigin);
  if (expected.protocol !== 'https:') {
    throw new Error(`Allowed origin must use https: (${allowedOrigin})`);
  }
  return (url: URL): boolean => url.protocol === 'https:' && url.origin === expected.origin;
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      out[key] = String(value);
    }
  }
  return out;
}

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
}

async function resolveWithSignal(
  hostname: string,
  lookupFn: DnsLookupFn,
  signal?: AbortSignal
): Promise<Array<{ address: string; family: number }>> {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
  if (!signal) {
    return lookupFn(hostname);
  }

  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(createAbortError(signal));
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  abortPromise.catch(() => {});

  try {
    return await Promise.race([lookupFn(hostname), abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function normalizeHostname(rawHostname: string): string {
  return stripBracketsAndZone(rawHostname).toLowerCase().replace(/\.+$/, '');
}

type NodeLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number
) => void;

type PinnedLookupFn = (
  hostname: string,
  options: LookupOptions | number | NodeLookupCallback,
  callback?: NodeLookupCallback
) => void;

function createPinnedLookup(
  expectedHostname: string,
  records: readonly DnsRecord[]
): PinnedLookupFn {
  const expected = normalizeHostname(expectedHostname);

  return (hostname, optionsOrCb, maybeCb) => {
    let options: LookupOptions;
    let callback: NodeLookupCallback;

    if (typeof optionsOrCb === 'function') {
      options = {};
      callback = optionsOrCb;
    } else if (typeof optionsOrCb === 'number') {
      options = { family: optionsOrCb };
      callback = maybeCb!;
    } else {
      options = optionsOrCb ?? {};
      callback = maybeCb!;
    }

    const requested = normalizeHostname(hostname);
    if (requested !== expected) {
      const err: NodeJS.ErrnoException = new Error(
        `Blocked unexpected DNS lookup for host: ${hostname} (expected ${expected})`
      );
      err.code = 'ERR_UNEXPECTED_HOSTNAME';
      callback(err);
      return;
    }

    const requestedFamily =
      options.family === 4 || options.family === 6 ? options.family : 0;
    const matched =
      requestedFamily === 0
        ? records
        : records.filter((record) => record.family === requestedFamily);

    if (matched.length === 0) {
      const err: NodeJS.ErrnoException = new Error(
        `Pinned DNS lookup has no matching address for host: ${hostname} (family ${requestedFamily})`
      );
      err.code = 'ENOTFOUND';
      callback(err);
      return;
    }

    if (options.all) {
      callback(
        null,
        matched.map((record) => ({
          address: record.address,
          family: record.family,
        }))
      );
      return;
    }

    callback(null, matched[0].address, matched[0].family);
  };
}

function createPinnedAgent(hostname: string, records: readonly DnsRecord[]): Agent {
  const lookup = createPinnedLookup(hostname, records);
  return new Agent({
    connections: 1,
    connect: {
      lookup: lookup as NonNullable<
        NonNullable<ConstructorParameters<typeof Agent>[0]>['connect']
      > extends { lookup?: infer L }
        ? L
        : never,
    },
  });
}

export interface ValidateTargetUrlOptions {
  hostPolicy?: HostPolicy;
  resolveDns?: boolean;
  lookupFn?: DnsLookupFn;
  signal?: AbortSignal;
}

interface ValidatedTarget {
  url: URL;
  hostname: string;
  addresses: DnsRecord[];
}

async function validateTargetUrlWithRecords(
  rawUrl: string,
  options: ValidateTargetUrlOptions = {}
): Promise<ValidatedTarget> {
  if (options.signal?.aborted) {
    throw createAbortError(options.signal);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTPS URL: ${parsed.protocol}//${parsed.host}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`Blocked URL with embedded credentials: ${parsed.origin}`);
  }

  const host = stripBracketsAndZone(parsed.hostname);
  if (isBlockedHostname(host)) {
    throw new Error(`Blocked private or internal host: ${host}`);
  }

  if (options.hostPolicy && !options.hostPolicy(parsed)) {
    throw new Error(`Blocked URL outside allowed host policy: ${parsed.origin}`);
  }

  const validatedAddresses: DnsRecord[] = [];
  const shouldResolveDns = options.lookupFn !== undefined || options.resolveDns === true;
  if (shouldResolveDns && isIP(host) === 0) {
    const lookupFn: DnsLookupFn =
      options.lookupFn ??
      ((h) => dnsLookup(h, { all: true, verbatim: true }));
    const records = await resolveWithSignal(host, lookupFn, options.signal);
    if (!records || records.length === 0) {
      throw new Error(`DNS resolution returned no addresses for host: ${host}`);
    }
    for (const record of records) {
      const cleanAddress = stripBracketsAndZone(record.address);
      const ipVersion = isIP(cleanAddress);
      if (ipVersion === 0 || isBlockedIpAddress(cleanAddress)) {
        throw new Error(
          `Blocked DNS resolution to private or internal IP (${record.address}) for host: ${host}`
        );
      }
      validatedAddresses.push({
        address: cleanAddress,
        family: record.family === 4 || record.family === 6 ? record.family : ipVersion,
      });
    }
  }

  return {
    url: parsed,
    hostname: normalizeHostname(host),
    addresses: validatedAddresses,
  };
}

/**
 * Validates a target URL against HTTPS-only, blocked hostname/IP, hostPolicy,
 * and optional DNS resolution checks.
 */
export async function validateTargetUrl(
  rawUrl: string,
  options: ValidateTargetUrlOptions = {}
): Promise<URL> {
  const validated = await validateTargetUrlWithRecords(rawUrl, options);
  return validated.url;
}

export interface SafeFetchOptions {
  fetchFn?: FetchFn;
  headers?: HeadersInit;
  method?: string;
  body?: BodyInit | null;
  signal?: AbortSignal;
  maxRedirects?: number;
  hostPolicy?: HostPolicy;
  resolveDns?: boolean;
  lookupFn?: DnsLookupFn;
}

/**
 * Performs an HTTP fetch with `redirect: 'manual'`, validating the initial URL
 * and every redirect hop against SSRF and host allowlist rules, pinning validated
 * DNS addresses on outbound connections, capping hops, and stripping sensitive
 * headers across origin boundaries.
 */
export async function safeFetch(
  url: string,
  options: SafeFetchOptions = {}
): Promise<Response> {
  const fetchFn: FetchFn = options.fetchFn ?? globalThis.fetch;
  const isDefaultFetch = fetchFn === globalThis.fetch;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const resolveDns =
    options.resolveDns ?? (options.lookupFn !== undefined || isDefaultFetch);

  let currentTarget = await validateTargetUrlWithRecords(url, {
    hostPolicy: options.hostPolicy,
    resolveDns,
    lookupFn: options.lookupFn,
    signal: options.signal,
  });
  let currentRequestUrl = url;

  let currentHeaders = normalizeHeaders(options.headers);
  let currentMethod = options.method;
  let currentBody = options.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }

    const requestInit: RequestInit = {
      redirect: 'manual',
      headers: { ...currentHeaders },
    };
    if (options.signal !== undefined) requestInit.signal = options.signal;
    if (currentMethod !== undefined) requestInit.method = currentMethod;
    if (currentBody !== undefined) requestInit.body = currentBody;

    let pinnedAgent: Agent | null = null;
    let response: Response;

    if (isDefaultFetch && currentTarget.addresses.length > 0) {
      pinnedAgent = createPinnedAgent(currentTarget.hostname, currentTarget.addresses);
      try {
        const undiciInit: UndiciRequestInit = {
          ...(requestInit as unknown as UndiciRequestInit),
          dispatcher: pinnedAgent,
        };
        response = (await undiciFetch(
          currentRequestUrl,
          undiciInit
        )) as unknown as Response;
      } catch (err) {
        await pinnedAgent.destroy().catch(() => {});
        throw err;
      }
    } else {
      response = await fetchFn(currentRequestUrl, requestInit);
    }

    if (!REDIRECT_STATUSES.has(response.status)) {
      if (pinnedAgent) {
        // Gracefully close the per-hop agent once the response body finishes
        // or is canceled, preventing keep-alive socket leaks without cutting
        // off streaming responses.
        void pinnedAgent.close().catch(() => {});
      }
      return response;
    }

    // Drain/cancel redirect body and close per-hop pinned agent to avoid holding sockets open
    try {
      if (response.body) {
        await response.body.cancel().catch(() => {});
      }
    } finally {
      if (pinnedAgent) {
        await pinnedAgent.close().catch(() => {});
      }
    }

    if (hop >= maxRedirects) {
      throw new Error(`Too many redirects (max ${maxRedirects}) from ${currentTarget.url.origin}`);
    }

    const location = response.headers.get('location');
    if (!location) {
      throw new Error(`Redirect response (${response.status}) missing Location header`);
    }

    let resolvedNext: URL;
    try {
      resolvedNext = new URL(location, currentTarget.url);
    } catch {
      throw new Error(`Invalid redirect Location header: ${location}`);
    }

    const validatedNext = await validateTargetUrlWithRecords(resolvedNext.toString(), {
      hostPolicy: options.hostPolicy,
      resolveDns,
      lookupFn: options.lookupFn,
      signal: options.signal,
    });

    if (validatedNext.url.origin !== currentTarget.url.origin) {
      currentHeaders = stripSensitiveHeaders(currentHeaders);
    }

    if (
      response.status === 303 &&
      currentMethod !== undefined &&
      currentMethod.toUpperCase() !== 'GET' &&
      currentMethod.toUpperCase() !== 'HEAD'
    ) {
      currentMethod = 'GET';
      currentBody = undefined;
    }

    currentTarget = validatedNext;
    currentRequestUrl = validatedNext.url.toString();
  }

  throw new Error(`Too many redirects (max ${maxRedirects})`);
}
