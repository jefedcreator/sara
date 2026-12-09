import { JWT } from 'google-auth-library';
import { env } from '@/env';
import { HttpException } from '@/utils/exceptions';
import type { AnalyticsDays } from './analytics';

/*
 * Google Search Console for the admin dashboard (admin spec 2026-12-08). Read-only: totals for the
 * window and the one before it, daily clicks, and the top ten searches and pages. The service
 * account key is read from the environment and never returned, logged or put in a message or a
 * cache key; every Google failure becomes one of six fixed 502 messages.
 */

export type SearchConsoleUnit = 'number' | 'percent' | 'decimal';

export type SearchConsoleMetric = {
  key: 'clicks' | 'impressions' | 'ctr' | 'position';
  label: string;
  count: number;
  previous: number;
  /** How the dashboard formats the value. */
  unit?: SearchConsoleUnit;
  /** Which way is good. Absent means higher. */
  better?: 'higher' | 'lower';
};

export type SearchRow = {
  /** The search text, or the page's path and query. */
  key: string;
  clicks: number;
  impressions: number;
  /** Percent points to one decimal: 2.6 means 2.6%. */
  ctr: number;
  position: number;
};

export type AdminSearchConsole = {
  days: AnalyticsDays;
  configured: boolean;
  note: string | null;
  /** The window's last day, YYYY-MM-DD in Pacific Time; null when not configured. */
  through: string | null;
  metrics: SearchConsoleMetric[];
  series: { key: string; label: string; points: { date: string; count: number }[] }[];
  top: { queries: SearchRow[]; pages: SearchRow[] };
};

export type SearchConsoleEnv = {
  GSC_SITE_URL?: string;
  GSC_SERVICE_ACCOUNT_B64?: string;
  GA_SERVICE_ACCOUNT_B64?: string;
};

export type SearchConsoleDeps = {
  fetch: typeof fetch;
  accessToken: (account: { client_email: string; private_key: string }) => Promise<string>;
  now: () => Date;
};

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

type CacheEntry =
  | { type: 'success'; data: AdminSearchConsole; expiresAt: number }
  | { type: 'failure'; error: HttpException; expiresAt: number };

type ApiRow = { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number };

const API = 'https://searchconsole.googleapis.com/webmasters/v3/sites';
/** Search Console reports in Pacific Time. */
const ZONE = 'America/Los_Angeles';
const PROBE_DAYS = 10;
const FALLBACK_LAG_DAYS = 3;
const TOP_ROWS = 10;
const SUCCESS_MS = 15 * 60 * 1000;
const FAILURE_MS = 60 * 1000;

const ERRORS = {
  rejected: 'Search Console rejected the service account',
  forbidden: "The service account can't see this Search Console site",
  unknownSite: "Search Console doesn't know that site",
  quota: 'Search Console quota exceeded',
  silent: "Search Console didn't answer",
  failed: 'Search Console answered with an error',
} as const;

/** One JWT client per account, so google-auth-library's token cache is reused. */
const jwtClients = new Map<string, JWT>();

async function defaultAccessToken(account: ServiceAccountKey): Promise<string> {
  let client = jwtClients.get(account.client_email);
  if (!client) {
    client = new JWT({
      email: account.client_email,
      key: account.private_key,
      scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
    });
    jwtClients.set(account.client_email, client);
  }
  const { token } = await client.getAccessToken();
  if (!token) throw new Error('No access token returned');
  return token;
}

function notConfigured(days: AnalyticsDays, note: string): AdminSearchConsole {
  return {
    days,
    configured: false,
    note,
    through: null,
    metrics: [],
    series: [],
    top: { queries: [], pages: [] },
  };
}

function validSiteUrl(value: string): boolean {
  if (/^sc-domain:[a-z0-9.-]+$/i.test(value)) return true;
  try {
    return new URL(value).protocol === 'https:' && value.endsWith('/');
  } catch {
    return false;
  }
}

function isBase64String(value: string): boolean {
  return value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/** The site and key from the environment, or the unconfigured answer naming what to fix. */
function validateConfig(
  config: SearchConsoleEnv,
  days: AnalyticsDays
): { siteUrl: string; account: ServiceAccountKey } | AdminSearchConsole {
  const siteUrl = config.GSC_SITE_URL;
  if (!siteUrl) return notConfigured(days, 'Set GSC_SITE_URL on the server and restart it.');
  if (!validSiteUrl(siteUrl)) {
    return notConfigured(
      days,
      'GSC_SITE_URL must be sc-domain:<domain> or an https:// address ending in /.'
    );
  }

  const name = config.GSC_SERVICE_ACCOUNT_B64 ? 'GSC_SERVICE_ACCOUNT_B64' : 'GA_SERVICE_ACCOUNT_B64';
  const encoded = config[name];
  if (!encoded) {
    return notConfigured(
      days,
      'Set GSC_SERVICE_ACCOUNT_B64 or GA_SERVICE_ACCOUNT_B64 on the server and restart it.'
    );
  }
  if (!isBase64String(encoded)) return notConfigured(days, `${name} isn't valid base64.`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    return notConfigured(days, `${name} doesn't decode to JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return notConfigured(days, `${name} needs client_email and private_key.`);
  }
  const { client_email, private_key } = parsed as Record<string, unknown>;
  if (typeof client_email !== 'string' || typeof private_key !== 'string') {
    return notConfigured(days, `${name} needs client_email and private_key.`);
  }
  return { siteUrl, account: { client_email, private_key } };
}

/** Today's date where Search Console counts, as YYYY-MM-DD. */
function pacificToday(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(now);
}

/** A calendar date `offset` days from `date`, with no clock or zone involved. */
function shift(date: string, offset: number): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}

const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const tenth = (value: number): number => Math.round(value * 10) / 10;

function toRow(row: ApiRow, key: string): SearchRow {
  return {
    key,
    clicks: row.clicks ?? 0,
    impressions: row.impressions ?? 0,
    ctr: tenth((row.ctr ?? 0) * 100),
    position: tenth(row.position ?? 0),
  };
}

/** A page's path and query, or the address as Google sent it when it isn't a URL. */
function pagePath(address: string): string {
  try {
    const url = new URL(address);
    return url.pathname + url.search;
  } catch {
    return address;
  }
}

/**
 * Creates a Search Console reader for one environment. Answers are cached per site and period,
 * and concurrent reads of the same key share one set of Google calls.
 */
export function createSearchConsole(
  config: SearchConsoleEnv,
  deps?: Partial<SearchConsoleDeps>
): { read(days: AnalyticsDays): Promise<AdminSearchConsole> } {
  const fetchFn = deps?.fetch ?? fetch;
  const getAccessToken = deps?.accessToken ?? defaultAccessToken;
  const getNow = deps?.now ?? (() => new Date());

  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<AdminSearchConsole>>();

  async function query(siteUrl: string, token: string, body: Record<string, unknown>): Promise<ApiRow[]> {
    let response: Response;
    try {
      response = await fetchFn(`${API}/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, type: 'web', dataState: 'final' }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new HttpException(ERRORS.silent, 502);
    }

    if (!response.ok) {
      if (response.status === 401) throw new HttpException(ERRORS.rejected, 502);
      if (response.status === 403) throw new HttpException(ERRORS.forbidden, 502);
      if (response.status === 404) throw new HttpException(ERRORS.unknownSite, 502);
      if (response.status === 429) throw new HttpException(ERRORS.quota, 502);
      throw new HttpException(ERRORS.failed, 502);
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new HttpException(ERRORS.failed, 502);
    }
    const rows = (data as { rows?: unknown } | null)?.rows;
    return Array.isArray(rows) ? (rows as ApiRow[]) : [];
  }

  async function performRead(
    days: AnalyticsDays,
    siteUrl: string,
    account: ServiceAccountKey
  ): Promise<AdminSearchConsole> {
    let token: string;
    try {
      token = await getAccessToken(account);
    } catch {
      throw new HttpException(ERRORS.rejected, 502);
    }

    // The latest day Google has finished counting ends the window, so a half-counted day never
    // reads as a fall.
    const today = pacificToday(getNow());
    const settled = await query(siteUrl, token, {
      startDate: shift(today, -PROBE_DAYS),
      endDate: today,
      dimensions: ['date'],
      rowLimit: 25,
    });
    const through =
      settled
        .map((row) => row.keys?.[0] ?? '')
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
        .sort()
        .at(-1) ?? shift(today, -FALLBACK_LAG_DAYS);

    const window = { startDate: shift(through, -(days - 1)), endDate: through };
    const before = { startDate: shift(through, -(2 * days - 1)), endDate: shift(through, -days) };

    const [current, previous, daily, queries, pages] = await Promise.all([
      query(siteUrl, token, window),
      query(siteUrl, token, before),
      query(siteUrl, token, { ...window, dimensions: ['date'], rowLimit: days }),
      query(siteUrl, token, { ...window, dimensions: ['query'], rowLimit: TOP_ROWS }),
      query(siteUrl, token, { ...window, dimensions: ['page'], rowLimit: TOP_ROWS }),
    ]);

    // Totals come from the report with no dimensions: Google leaves anonymised searches out of
    // row results, so rows never add up to the property's own totals.
    const now = toRow(current[0] ?? {}, '');
    const then = toRow(previous[0] ?? {}, '');

    const byDate = new Map(daily.map((row) => [row.keys?.[0] ?? '', row.clicks ?? 0]));
    const points = Array.from({ length: days }, (_, i) => {
      const date = shift(window.startDate, i);
      return { date, count: byDate.get(date) ?? 0 };
    });

    return {
      days,
      configured: true,
      note: `Search Console counts up to ${shortDate.format(new Date(`${through}T00:00:00Z`))}. Its figures settle two to three days after the day itself.`,
      through,
      metrics: [
        { key: 'clicks', label: 'Clicks', count: now.clicks, previous: then.clicks, unit: 'number' },
        {
          key: 'impressions',
          label: 'Impressions',
          count: now.impressions,
          previous: then.impressions,
          unit: 'number',
        },
        { key: 'ctr', label: 'Click-through rate', count: now.ctr, previous: then.ctr, unit: 'percent' },
        {
          key: 'position',
          label: 'Average position',
          count: now.position,
          previous: then.position,
          unit: 'decimal',
          better: 'lower',
        },
      ],
      series: [{ key: 'clicks', label: 'Clicks', points }],
      top: {
        queries: queries.map((row) => toRow(row, row.keys?.[0] ?? '')),
        pages: pages.map((row) => toRow(row, pagePath(row.keys?.[0] ?? ''))),
      },
    };
  }

  return {
    async read(days: AnalyticsDays): Promise<AdminSearchConsole> {
      const configured = validateConfig(config, days);
      if ('configured' in configured) return configured;

      const { siteUrl, account } = configured;
      const key = `${siteUrl}|${days}`;

      const cached = cache.get(key);
      if (cached) {
        if (cached.expiresAt > getNow().getTime()) {
          if (cached.type === 'success') return cached.data;
          throw cached.error;
        }
        cache.delete(key);
      }

      const running = inFlight.get(key);
      if (running) return running;

      const request = (async () => {
        try {
          const data = await performRead(days, siteUrl, account);
          cache.set(key, { type: 'success', data, expiresAt: getNow().getTime() + SUCCESS_MS });
          return data;
        } catch (error) {
          const mapped =
            error instanceof HttpException ? error : new HttpException(ERRORS.failed, 502);
          cache.set(key, { type: 'failure', error: mapped, expiresAt: getNow().getTime() + FAILURE_MS });
          throw mapped;
        } finally {
          inFlight.delete(key);
        }
      })();

      inFlight.set(key, request);
      return request;
    },
  };
}

let defaultReader: { read(days: AnalyticsDays): Promise<AdminSearchConsole> } | undefined;

/** Reads Search Console with the server's environment. Created once and shared across requests. */
export function readSearchConsole(days: AnalyticsDays): Promise<AdminSearchConsole> {
  defaultReader ??= createSearchConsole({
    GSC_SITE_URL: env.GSC_SITE_URL,
    GSC_SERVICE_ACCOUNT_B64: env.GSC_SERVICE_ACCOUNT_B64,
    GA_SERVICE_ACCOUNT_B64: env.GA_SERVICE_ACCOUNT_B64,
  });
  return defaultReader.read(days);
}
