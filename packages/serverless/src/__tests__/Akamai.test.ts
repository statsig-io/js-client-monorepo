import fetchMock from 'jest-fetch-mock';
import { DcsResponseString } from 'statsig-test-helpers';

import { Log } from '@statsig/client-core';

import {
  EdgeKVLike,
  StatsigAkamaiClient,
  handleWithStatsig,
} from '../provider/akamai';

describe('StatsigAkamaiClient', () => {
  const sdkKey = 'client-test-sdk-key';
  const user = { userID: 'a-user' };

  let client: StatsigAkamaiClient;
  let edgeKV: { getText: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.resetMocks();
    client = new StatsigAkamaiClient(sdkKey);
    edgeKV = { getText: jest.fn() };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('options', () => {
    it('disables logging and network traffic by default', () => {
      const options = client['_options'];

      expect(options.loggingEnabled).toBe('disabled');
      expect(options.networkConfig?.preventAllNetworkTraffic).toBe(true);
    });

    it('keeps options passed by the caller', () => {
      const custom = new StatsigAkamaiClient(sdkKey, {
        environment: { tier: 'staging' },
        networkConfig: { preventAllNetworkTraffic: false },
      });
      const options = custom['_options'];

      expect(options.environment).toEqual({ tier: 'staging' });
      expect(options.networkConfig?.preventAllNetworkTraffic).toBe(false);
      expect(options.loggingEnabled).toBe('disabled');
    });

    it('keeps the defaults when options are explicitly undefined', () => {
      const custom = new StatsigAkamaiClient(sdkKey, {
        loggingEnabled: undefined,
        networkConfig: { preventAllNetworkTraffic: undefined },
      });
      const options = custom['_options'];

      expect(options.loggingEnabled).toBe('disabled');
      expect(options.networkConfig?.preventAllNetworkTraffic).toBe(true);
    });

    it.each([
      [true, 'disabled'],
      [false, 'browser-only'],
    ])(
      'maps the deprecated disableLogging: %s to loggingEnabled: %s',
      (disableLogging, expected) => {
        const warn = jest.spyOn(Log, 'warn').mockImplementation();

        const custom = new StatsigAkamaiClient(sdkKey, { disableLogging });
        const options = custom['_options'];

        expect(options.loggingEnabled).toBe(expected);
        expect(options.disableLogging).toBeUndefined();
        expect(warn).not.toHaveBeenCalledWith(
          expect.stringContaining(
            'Detected both loggingEnabled and disableLogging',
          ),
        );
      },
    );
  });

  describe('when EdgeKV returns specs', () => {
    beforeEach(() => {
      edgeKV.getText.mockResolvedValue(DcsResponseString);
    });

    it('initializes and evaluates', async () => {
      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(true);
      expect(result.source).toBe('Bootstrap');
      expect(client.checkGate('a_gate', user)).toBe(true);
      expect(client.getDynamicConfig('a_dynamic_config', user).value).toEqual({
        red: '#FF0000',
        blue: '#00FF00',
        green: '#0000FF',
      });
    });

    it('reads the rulesets item by default', async () => {
      await client.initializeFromEdgeKV(edgeKV);

      expect(edgeKV.getText).toHaveBeenCalledWith({
        item: 'rulesets',
        default_value: null,
      });
    });

    it('reads a custom item and passes the timeout', async () => {
      await client.initializeFromEdgeKV(edgeKV, {
        item: 'my-item',
        timeout: 500,
      });

      expect(edgeKV.getText).toHaveBeenCalledWith({
        item: 'my-item',
        default_value: null,
        timeout: 500,
      });
    });

    it('makes no network requests', async () => {
      await client.initializeFromEdgeKV(edgeKV);
      client.checkGate('a_gate', user);
      client.getExperiment('a_experiment', user);
      await client.flush();

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('when the client is already initialized', () => {
    it('refuses to initialize again and keeps its specs', async () => {
      edgeKV.getText.mockResolvedValue(DcsResponseString);
      await client.initializeFromEdgeKV(edgeKV);
      const setData = jest.spyOn(client.dataAdapter, 'setData');
      const logError = jest.spyOn(Log, 'error').mockImplementation();

      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain('already initialized');
      expect(edgeKV.getText).toHaveBeenCalledTimes(1);
      expect(setData).not.toHaveBeenCalled();
      expect(client.checkGate('a_gate', user)).toBe(true);
      expect(logError).toHaveBeenCalledTimes(1);
    });

    it('refuses after a failed initialization too', async () => {
      edgeKV.getText.mockResolvedValueOnce('{not json');
      await client.initializeFromEdgeKV(edgeKV);
      const logError = jest.spyOn(Log, 'error').mockImplementation();

      edgeKV.getText.mockResolvedValueOnce(DcsResponseString);
      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toContain('already initialized');
      expect(edgeKV.getText).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledTimes(1);
    });

    it('lets only one of two concurrent calls initialize', async () => {
      edgeKV.getText.mockResolvedValue(DcsResponseString);
      const setData = jest.spyOn(client.dataAdapter, 'setData');
      jest.spyOn(Log, 'error').mockImplementation();

      const results = await Promise.all([
        client.initializeFromEdgeKV(edgeKV),
        client.initializeFromEdgeKV(edgeKV),
      ]);

      expect(results.map((result) => result.success)).toEqual([true, false]);
      expect(results[1].error?.message).toContain('already initialized');
      expect(setData).toHaveBeenCalledTimes(1);
      expect(client.checkGate('a_gate', user)).toBe(true);
    });
  });

  describe('validation errors', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['an object without getText', {}],
    ])('fails when the EdgeKV instance is %s', async (_, value) => {
      const result = await client.initializeFromEdgeKV(
        value as unknown as EdgeKVLike,
      );

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe('Invalid EdgeKV instance provided');
    });

    it.each(['', '   '])('fails when the item is "%s"', async (item) => {
      const result = await client.initializeFromEdgeKV(edgeKV, { item });

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe('Invalid EdgeKV item provided');
      expect(edgeKV.getText).not.toHaveBeenCalled();
    });
  });

  describe('when EdgeKV has no usable specs', () => {
    let setData: jest.SpyInstance;

    beforeEach(() => {
      setData = jest.spyOn(client.dataAdapter, 'setData');
    });

    it.each([
      ['null', null],
      ['undefined', undefined],
      ['an empty string', ''],
    ])('fails when EdgeKV returns %s', async (_, value) => {
      edgeKV.getText.mockResolvedValue(value);

      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(
        'Failed to fetch specs from EdgeKV item "rulesets"',
      );
      expect(setData).not.toHaveBeenCalled();
    });

    it('fails when the EdgeKV read throws, and logs it once', async () => {
      const readError = new Error('EdgeKV timeout');
      edgeKV.getText.mockRejectedValue(readError);
      const logError = jest.spyOn(Log, 'error').mockImplementation();

      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(
        'Failed to fetch specs from EdgeKV item "rulesets"',
      );
      expect(setData).not.toHaveBeenCalled();
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledWith(
        'Failed to fetch specs from EdgeKV item "rulesets"',
        readError,
      );
    });

    it('fails when the item is not valid JSON', async () => {
      edgeKV.getText.mockResolvedValue('{not json');

      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(
        'EdgeKV item "rulesets" does not contain valid config specs',
      );
    });

    it('fails when the specs have no updates', async () => {
      edgeKV.getText.mockResolvedValue(
        JSON.stringify({
          ...JSON.parse(DcsResponseString),
          has_updates: false,
        }),
      );

      const result = await client.initializeFromEdgeKV(edgeKV);

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(
        'EdgeKV item "rulesets" does not contain valid config specs',
      );
    });
  });

  it('does not support initializeViaURL', async () => {
    const result = await client.initializeViaURL('https://example.com/specs');

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('initializeFromEdgeKV');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('handleWithStatsig', () => {
  const request = { path: '/' };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes the request and an initialized client to the handler', async () => {
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    const handler = jest.fn(
      (_req: typeof request, client: StatsigAkamaiClient) =>
        client.checkGate('a_gate', { userID: 'a-user' }),
    );

    const responseProvider = handleWithStatsig(handler, {
      sdkKey: 'client-test-sdk-key',
      edgeKV,
      item: 'my-item',
    });
    const response = await responseProvider(request);

    expect(response).toBe(true);
    expect(handler).toHaveBeenCalledWith(
      request,
      expect.any(StatsigAkamaiClient),
    );
    expect(edgeKV.getText).toHaveBeenCalledWith({
      item: 'my-item',
      default_value: null,
    });
  });

  it('still runs the handler when initialization fails', async () => {
    const edgeKV = { getText: jest.fn().mockResolvedValue(null) };
    const handler = jest.fn(
      (_req: typeof request, client: StatsigAkamaiClient) =>
        client.checkGate('a_gate', { userID: 'a-user' }),
    );

    const responseProvider = handleWithStatsig(handler, {
      sdkKey: 'client-test-sdk-key',
      edgeKV,
    });

    await expect(responseProvider(request)).resolves.toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('uses a new client for each request', async () => {
    const specs = JSON.parse(DcsResponseString);
    const withoutAGate = JSON.stringify({
      ...specs,
      time: specs.time + 1,
      feature_gates: specs.feature_gates.filter(
        (gate: { name: string }) => gate.name !== 'a_gate',
      ),
    });
    const edgeKV = {
      getText: jest
        .fn()
        .mockResolvedValueOnce(DcsResponseString)
        .mockResolvedValueOnce(withoutAGate),
    };
    const clients: StatsigAkamaiClient[] = [];
    const results: boolean[] = [];

    const responseProvider = handleWithStatsig(
      (_req: typeof request, client: StatsigAkamaiClient) => {
        clients.push(client);
        results.push(client.checkGate('a_gate', { userID: 'a-user' }));
      },
      { sdkKey: 'client-test-sdk-key', edgeKV },
    );
    await responseProvider(request);
    await responseProvider(request);

    expect(clients[0]).not.toBe(clients[1]);
    expect(results).toEqual([true, false]);
  });

  it('shuts the client down before returning the response', async () => {
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    const steps: string[] = [];

    const responseProvider = handleWithStatsig(
      (_req: typeof request, client: StatsigAkamaiClient) => {
        jest
          .spyOn(client, 'shutdown')
          .mockImplementation(() =>
            Promise.resolve().then(() => void steps.push('shut down')),
          );
        steps.push('handled');
        return 'response';
      },
      { sdkKey: 'client-test-sdk-key', edgeKV },
    );

    await expect(responseProvider(request)).resolves.toBe('response');
    expect(steps).toEqual(['handled', 'shut down']);
  });

  it('shuts the client down when the handler throws', async () => {
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    const handlerError = new Error('handler failed');
    let shutdown: jest.SpyInstance | undefined;

    const responseProvider = handleWithStatsig(
      async (_req: typeof request, client: StatsigAkamaiClient) => {
        shutdown = jest.spyOn(client, 'shutdown');
        await Promise.resolve();
        throw handlerError;
      },
      { sdkKey: 'client-test-sdk-key', edgeKV },
    );

    await expect(responseProvider(request)).rejects.toBe(handlerError);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('passes statsigOptions to the client', async () => {
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    let options: unknown;

    const responseProvider = handleWithStatsig(
      (_req: typeof request, client: StatsigAkamaiClient) => {
        options = client['_options'];
      },
      {
        sdkKey: 'client-test-sdk-key',
        edgeKV,
        statsigOptions: { environment: { tier: 'staging' } },
      },
    );
    await responseProvider(request);

    expect(options).toMatchObject({
      environment: { tier: 'staging' },
      loggingEnabled: 'disabled',
    });
  });
});
