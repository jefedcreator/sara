import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@/utils/exceptions';
import { createSearchConsole, readSearchConsole } from '../search-console';

const env = vi.hoisted(() => {
  const values: {
    GSC_SITE_URL?: string;
    GSC_SERVICE_ACCOUNT_B64?: string;
    GA_SERVICE_ACCOUNT_B64?: string;
  } = {};
  return values;
});

vi.mock('@/env', () => ({ env }));

const SITE = 'sc-domain:usestrive.run';
const ENDPOINT =
  'https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Ausestrive.run/searchAnalytics/query';
const PRIVATE_KEY =
  '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC5\n-----END PRIVATE KEY-----\n';
const ACCOUNT = { client_email: 'gsc@example.iam.gserviceaccount.com', private_key: PRIVATE_KEY };
const OTHER = { client_email: 'ga@example.iam.gserviceaccount.com', private_key: PRIVATE_KEY };
const b64 = (text: string) => Buffer.from(text).toString('base64');
const VALID = b64(JSON.stringify(ACCOUNT));
/** 12:00 on 6 Dec in Pacific Time. */
const NOW = new Date('2026-12-06T20:00:00Z');

type Row = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };

interface Tables {
  /** Dates the settled-day probe returns. */
  probe?: string[];
  /** The no-dimension report, by its startDate. */
  totals?: Record<string, Row>;
  daily?: Row[];
  queries?: Row[];
  pages?: Row[];
}

const CURRENT: Row = { clicks: 1240, impressions: 48210, ctr: 0.025721, position: 14.2783 };
const PREVIOUS: Row = { clicks: 1107, impressions: 44620, ctr: 0.02481, position: 15.512 };
const SETTLED = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** A fake Search Console that answers each request by what its body asks for. */
function google(tables: Tables = {}) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string) as {
      startDate: string;
      dimensions?: string[];
      rowLimit?: number;
    };
    const dimension = body.dimensions?.[0];
    let rows: Row[] | undefined;
    if (dimension === 'date' && body.rowLimit === 25) {
      rows = (tables.probe ?? SETTLED).map((date) => ({
        keys: [date],
        clicks: 1,
        impressions: 1,
        ctr: 1,
        position: 1,
      }));
    } else if (dimension === 'date') rows = tables.daily;
    else if (dimension === 'query') rows = tables.queries;
    else if (dimension === 'page') rows = tables.pages;
    else {
      const totals = (tables.totals ?? { '2026-11-28': CURRENT, '2026-11-21': PREVIOUS })[
        body.startDate
      ];
      rows = totals ? [totals] : undefined;
    }
    return ok(rows && rows.length > 0 ? { rows, responseAggregationType: 'byProperty' } : {});
  });
}

function reader(
  overrides: { env?: Parameters<typeof createSearchConsole>[0]; tables?: Tables; now?: () => Date } = {}
) {
  const fetchMock = google(overrides.tables);
  const accessToken = vi.fn().mockResolvedValue('tok');
  const sc = createSearchConsole(overrides.env ?? { GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: VALID }, {
    fetch: fetchMock as unknown as typeof fetch,
    accessToken,
    now: overrides.now ?? (() => NOW),
  });
  return { sc, fetchMock, accessToken };
}

const bodies = (fetchMock: ReturnType<typeof google>) =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as Record<string, unknown>);

describe('search console kit', () => {
  beforeEach(() => {
    env.GSC_SITE_URL = undefined;
    env.GSC_SERVICE_ACCOUNT_B64 = undefined;
    env.GA_SERVICE_ACCOUNT_B64 = undefined;
  });

  describe('requests and responses', () => {
    it('asks for the settled day, then totals for both windows, the daily line and the top searches and pages', async () => {
      const { sc, fetchMock } = reader();

      const result = await sc.read(7);

      expect(fetchMock).toHaveBeenCalledTimes(6);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(url as string).toBe(ENDPOINT);
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
      }
      const common = { type: 'web', dataState: 'final' };
      const window = { startDate: '2026-11-28', endDate: '2026-12-04' };
      expect(bodies(fetchMock)[0]).toEqual({
        startDate: '2026-11-26',
        endDate: '2026-12-06',
        dimensions: ['date'],
        rowLimit: 25,
        ...common,
      });
      expect(bodies(fetchMock)).toEqual(
        expect.arrayContaining([
          { ...window, ...common },
          { startDate: '2026-11-21', endDate: '2026-11-27', ...common },
          { ...window, dimensions: ['date'], rowLimit: 7, ...common },
          { ...window, dimensions: ['query'], rowLimit: 10, ...common },
          { ...window, dimensions: ['page'], rowLimit: 10, ...common },
        ])
      );
      expect(result.configured).toBe(true);
      expect(result.days).toBe(7);
      expect(result.through).toBe('2026-12-04');
    });

    it('maps totals to four tiles: CTR as percent points, position as a decimal where lower is better', async () => {
      const { sc } = reader();

      const result = await sc.read(7);

      expect(result.metrics).toEqual([
        { key: 'clicks', label: 'Clicks', count: 1240, previous: 1107, unit: 'number' },
        { key: 'impressions', label: 'Impressions', count: 48210, previous: 44620, unit: 'number' },
        { key: 'ctr', label: 'Click-through rate', count: 2.6, previous: 2.5, unit: 'percent' },
        {
          key: 'position',
          label: 'Average position',
          count: 14.3,
          previous: 15.5,
          unit: 'decimal',
          better: 'lower',
        },
      ]);
    });

    it('takes the clicks tile from the report with no dimensions, never the sum of rows', async () => {
      const day = (date: string, clicks: number): Row => ({
        keys: [date],
        clicks,
        impressions: 1,
        ctr: 0,
        position: 1,
      });
      const { sc } = reader({
        tables: {
          daily: [day('2026-11-28', 400), day('2026-11-29', 500)],
          queries: [{ keys: ['strive app'], clicks: 450, impressions: 1, ctr: 0, position: 1 }],
        },
      });

      const result = await sc.read(7);

      expect(result.metrics[0]).toMatchObject({ key: 'clicks', count: 1240 });
    });

    it('fills days Google omitted with 0 at the start, the middle and the end', async () => {
      const { sc } = reader({
        tables: {
          daily: [
            { keys: ['2026-11-29'], clicks: 5, impressions: 50, ctr: 0.1, position: 4 },
            { keys: ['2026-12-02'], clicks: 9, impressions: 90, ctr: 0.1, position: 4 },
          ],
        },
      });

      const result = await sc.read(7);

      expect(result.series).toEqual([
        {
          key: 'clicks',
          label: 'Clicks',
          points: [
            { date: '2026-11-28', count: 0 },
            { date: '2026-11-29', count: 5 },
            { date: '2026-11-30', count: 0 },
            { date: '2026-12-01', count: 0 },
            { date: '2026-12-02', count: 9 },
            { date: '2026-12-03', count: 0 },
            { date: '2026-12-04', count: 0 },
          ],
        },
      ]);
    });

    it('falls back to three days before today in Pacific Time when the probe has no rows', async () => {
      const { sc, fetchMock } = reader({
        tables: { probe: [] },
        // 21:00 on 5 Dec in Pacific Time, already 6 Dec in UTC.
        now: () => new Date('2026-12-06T05:00:00Z'),
      });

      const result = await sc.read(7);

      expect(bodies(fetchMock)[0]).toMatchObject({ startDate: '2026-11-25', endDate: '2026-12-05' });
      expect(result.through).toBe('2026-12-02');
      expect(bodies(fetchMock)).toEqual(
        expect.arrayContaining([expect.objectContaining({ startDate: '2026-11-26', endDate: '2026-12-02' })])
      );
    });

    it('sends pages as their path and query, and searches as Google wrote them', async () => {
      const page = (url: string): Row => ({ keys: [url], clicks: 1, impressions: 10, ctr: 0.1, position: 2 });
      const { sc } = reader({
        tables: {
          queries: [{ keys: ['strive app'], clicks: 310, impressions: 7560, ctr: 0.041005, position: 3.2361 }],
          pages: [
            page('https://www.usestrive.run/'),
            page('https://www.usestrive.run/blog/x?y=1'),
            page('not a url'),
          ],
        },
      });

      const result = await sc.read(7);

      expect(result.top.queries).toEqual([
        { key: 'strive app', clicks: 310, impressions: 7560, ctr: 4.1, position: 3.2 },
      ]);
      expect(result.top.pages.map((row) => row.key)).toEqual(['/', '/blog/x?y=1', 'not a url']);
    });

    it('names the last counted day in the note', async () => {
      const { sc } = reader();

      const result = await sc.read(7);

      expect(result.note).toBe(
        'Search Console counts up to 4 Dec. Its figures settle two to three days after the day itself.'
      );
    });

    it('answers zeros, not an error, when Google has no rows for the window', async () => {
      const { sc } = reader({ tables: { totals: {} } });

      const result = await sc.read(30);

      expect(result.configured).toBe(true);
      expect(result.metrics.map((m) => [m.count, m.previous])).toEqual([
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
      ]);
      expect(result.top).toEqual({ queries: [], pages: [] });
      expect(result.series[0]?.points).toHaveLength(30);
    });
  });

  describe('configuration', () => {
    const URL_NOTE = 'GSC_SITE_URL must be sc-domain:<domain> or an https:// address ending in /.';

    it.each([
      [{}, 'Set GSC_SITE_URL on the server and restart it.'],
      [{ GSC_SITE_URL: 'usestrive.run', GA_SERVICE_ACCOUNT_B64: VALID }, URL_NOTE],
      [{ GSC_SITE_URL: 'http://usestrive.run/', GA_SERVICE_ACCOUNT_B64: VALID }, URL_NOTE],
      [{ GSC_SITE_URL: 'https://www.usestrive.run', GA_SERVICE_ACCOUNT_B64: VALID }, URL_NOTE],
      [{ GSC_SITE_URL: SITE }, 'Set GSC_SERVICE_ACCOUNT_B64 or GA_SERVICE_ACCOUNT_B64 on the server and restart it.'],
      [{ GSC_SITE_URL: SITE, GSC_SERVICE_ACCOUNT_B64: '%%%' }, "GSC_SERVICE_ACCOUNT_B64 isn't valid base64."],
      [{ GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: b64('not json') }, "GA_SERVICE_ACCOUNT_B64 doesn't decode to JSON."],
      [
        { GSC_SITE_URL: SITE, GSC_SERVICE_ACCOUNT_B64: b64('{"client_email":"a@b"}') },
        'GSC_SERVICE_ACCOUNT_B64 needs client_email and private_key.',
      ],
    ])('%o answers configured: false with its note and calls nothing', async (config, note) => {
      const { sc, fetchMock, accessToken } = reader({ env: config });

      const result = await sc.read(30);

      expect(result).toEqual({
        days: 30,
        configured: false,
        note,
        through: null,
        metrics: [],
        series: [],
        top: { queries: [], pages: [] },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(accessToken).not.toHaveBeenCalled();
    });

    it('prefers GSC_SERVICE_ACCOUNT_B64 over GA_SERVICE_ACCOUNT_B64', async () => {
      const { sc, accessToken } = reader({
        env: {
          GSC_SITE_URL: SITE,
          GSC_SERVICE_ACCOUNT_B64: VALID,
          GA_SERVICE_ACCOUNT_B64: b64(JSON.stringify(OTHER)),
        },
      });

      await sc.read(7);

      expect(accessToken).toHaveBeenCalledWith(ACCOUNT);
    });

    it('accepts an https URL-prefix property and encodes it in the path', async () => {
      const { sc, fetchMock } = reader({
        env: { GSC_SITE_URL: 'https://www.usestrive.run/', GA_SERVICE_ACCOUNT_B64: VALID },
      });

      const result = await sc.read(7);

      expect(result.configured).toBe(true);
      expect(fetchMock.mock.calls[0]?.[0] as string).toBe(
        'https://searchconsole.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fwww.usestrive.run%2F/searchAnalytics/query'
      );
    });
  });

  describe('errors', () => {
    const status = (code: number) => () => Promise.resolve(new Response('nope', { status: code }));

    it.each([
      ['the token exchange throws', null, 'Search Console rejected the service account'],
      ['Google answers 401', status(401), 'Search Console rejected the service account'],
      ['Google answers 403', status(403), "The service account can't see this Search Console site"],
      ['Google answers 404', status(404), "Search Console doesn't know that site"],
      ['Google answers 429', status(429), 'Search Console quota exceeded'],
      ['Google answers 500', status(500), 'Search Console answered with an error'],
      ['fetch throws', () => Promise.reject(new Error('network down')), "Search Console didn't answer"],
      [
        'Google answers 200 with invalid JSON',
        () => Promise.resolve(new Response('<html>', { status: 200 })),
        'Search Console answered with an error',
      ],
    ])('%s → 502 %s', async (_case, answer, message) => {
      const sc = createSearchConsole(
        { GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: VALID },
        {
          fetch: vi.fn(answer ?? (() => Promise.resolve(ok({})))) as unknown as typeof fetch,
          accessToken: answer
            ? vi.fn().mockResolvedValue('tok')
            : vi.fn().mockRejectedValue(new Error('invalid_grant')),
          now: () => NOW,
        }
      );

      const error = await sc.read(7).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).statusCode).toBe(502);
      expect((error as HttpException).message).toBe(message);
    });

    it('no output ever contains the private key', async () => {
      const leakyToken = createSearchConsole(
        { GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: VALID },
        {
          fetch: vi.fn() as unknown as typeof fetch,
          accessToken: vi.fn().mockRejectedValue(new Error(`bad key ${PRIVATE_KEY}`)),
          now: () => NOW,
        }
      );
      const leakyGoogle = createSearchConsole(
        { GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: VALID },
        {
          fetch: vi.fn(() =>
            Promise.resolve(new Response(`denied for ${PRIVATE_KEY}`, { status: 403 }))
          ) as unknown as typeof fetch,
          accessToken: vi.fn().mockResolvedValue('tok'),
          now: () => NOW,
        }
      );

      for (const sc of [leakyToken, leakyGoogle]) {
        const error = (await sc.read(7).catch((e: unknown) => e)) as HttpException;
        expect(error.message).not.toContain('BEGIN PRIVATE KEY');
        expect(JSON.stringify(error)).not.toContain('BEGIN PRIVATE KEY');
        expect(String(error.stack)).not.toContain('BEGIN PRIVATE KEY');
      }
    });
  });

  describe('caching', () => {
    it('one answer per site and period within 15 minutes, then asks again', async () => {
      let now = NOW;
      const { sc, fetchMock } = reader({ now: () => now });

      await sc.read(7);
      expect(fetchMock).toHaveBeenCalledTimes(6);

      now = new Date(NOW.getTime() + 14 * 60 * 1000);
      await sc.read(7);
      expect(fetchMock).toHaveBeenCalledTimes(6);

      now = new Date(NOW.getTime() + 15 * 60 * 1000 + 1);
      await sc.read(7);
      expect(fetchMock).toHaveBeenCalledTimes(12);

      await sc.read(30);
      expect(fetchMock).toHaveBeenCalledTimes(18);
    });

    it('a failure is remembered for 60 seconds', async () => {
      let now = NOW;
      const fetchMock = vi.fn(() => Promise.resolve(new Response('slow down', { status: 429 })));
      const sc = createSearchConsole(
        { GSC_SITE_URL: SITE, GA_SERVICE_ACCOUNT_B64: VALID },
        { fetch: fetchMock as unknown as typeof fetch, accessToken: vi.fn().mockResolvedValue('tok'), now: () => now }
      );

      await expect(sc.read(7)).rejects.toThrow('Search Console quota exceeded');
      const calls = fetchMock.mock.calls.length;

      now = new Date(NOW.getTime() + 59 * 1000);
      await expect(sc.read(7)).rejects.toThrow('Search Console quota exceeded');
      expect(fetchMock).toHaveBeenCalledTimes(calls);

      now = new Date(NOW.getTime() + 60 * 1000 + 1);
      await expect(sc.read(7)).rejects.toThrow('Search Console quota exceeded');
      expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
    });

    it('concurrent calls share one request', async () => {
      const { sc, fetchMock } = reader();

      const [a, b] = await Promise.all([sc.read(30), sc.read(30)]);

      expect(a).toBe(b);
      expect(fetchMock).toHaveBeenCalledTimes(6);
    });
  });

  describe('readSearchConsole', () => {
    it('reads GSC_SITE_URL and the keys from @/env', async () => {
      const result = await readSearchConsole(7);

      expect(result).toMatchObject({
        days: 7,
        configured: false,
        note: 'Set GSC_SITE_URL on the server and restart it.',
      });
    });
  });
});
