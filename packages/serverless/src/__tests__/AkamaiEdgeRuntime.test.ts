/**
 * Simulates the Akamai EdgeWorkers runtime: neither a browser nor a server
 * the SDK recognises (no window, no Node `process`), and no `performance`.
 */
import fetchMock from 'jest-fetch-mock';
import { DcsResponseString } from 'statsig-test-helpers';

import {
  EventLogger,
  Log,
  _getStatsigGlobal,
  _notifyVisibilityChanged,
} from '@statsig/client-core';

import { StatsigAkamaiClient, handleWithStatsig } from '../provider/akamai';

// EventLogger imports _isServerEnv from './SafeJs' directly, so mock that
// module rather than the @statsig/client-core entry point.
jest.mock('../../../client-core/src/SafeJs', () => ({
  ...jest.requireActual('../../../client-core/src/SafeJs'),
  _isServerEnv: () => false,
}));

describe('StatsigAkamaiClient in an EdgeWorker-like runtime', () => {
  const user = { userID: 'a-user' };
  const originalPerformance = globalThis.performance;
  let setTimeoutSpy: jest.SpyInstance;

  beforeEach(() => {
    fetchMock.resetMocks();
    Object.defineProperty(globalThis, 'performance', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setTimeoutSpy.mockRestore();
    Object.defineProperty(globalThis, 'performance', {
      value: originalPerformance,
      configurable: true,
      writable: true,
    });
  });

  it('initializes and evaluates without performance', async () => {
    const client = new StatsigAkamaiClient('client-test-sdk-key');
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };

    const result = await client.initializeFromEdgeKV(edgeKV);

    expect(result.success).toBe(true);
    expect(result.error).toBeNull();
    expect(client.checkGate('a_gate', user)).toBe(true);
  });

  it('schedules no flush timers and makes no requests', async () => {
    const client = new StatsigAkamaiClient('client-test-sdk-key');
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };

    await client.initializeFromEdgeKV(edgeKV);
    client.checkGate('a_gate', user);
    client.getExperiment('a_experiment', user);
    client.getLayer('a_layer', user);

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not save exposures when logging is disabled', async () => {
    const client = new StatsigAkamaiClient('client-test-sdk-key');
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    const logger = client['_logger'];
    const storeSpy = jest.spyOn(logger as any, '_storeEventToStorage');

    await client.initializeFromEdgeKV(edgeKV);
    client.checkGate('a_gate', user);
    client.getDynamicConfig('a_dynamic_config', user);
    client.getExperiment('a_experiment', user);
    client.getLayer('a_layer', user).get('a_string');

    expect(storeSpy).not.toHaveBeenCalled();
    expect(logger['_getEventsFromStorage'](logger['_getStorageKey']())).toEqual(
      [],
    );
  });

  it('starts logging when it is turned on at runtime', async () => {
    const client = new StatsigAkamaiClient('client-test-sdk-key');
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    const logger = client['_logger'];
    const addEvent = jest.fn();
    jest.spyOn(logger as any, '_initFlushCoordinator').mockReturnValue({
      addEvent,
      checkQuickFlush: jest.fn(),
      startScheduledFlushCycle: jest.fn(),
      loadAndRetryShutdownFailedEvents: jest.fn().mockResolvedValue(undefined),
      setLoggingEnabled: jest.fn(),
    });

    await client.initializeFromEdgeKV(edgeKV);
    client.checkGate('a_gate', user);
    expect(addEvent).not.toHaveBeenCalled();

    client.updateRuntimeOptions({ loggingEnabled: 'always' });
    client.checkGate('a_gate', user);

    expect(addEvent).toHaveBeenCalledTimes(1);
    expect(logger['_initFlushCoordinator']).toHaveBeenCalled();
    await client.shutdown();
  });

  it('does not start the browser event logger when logging is turned on', async () => {
    const startSpy = jest.spyOn(EventLogger.prototype, 'start');
    const client = new StatsigAkamaiClient('client-test-sdk-key', {
      loggingEnabled: 'always',
    });
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };

    await client.initializeFromEdgeKV(edgeKV);

    expect(startSpy).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    await client.shutdown();
  });

  it('keeps only the newest client per SDK key in the global registry', () => {
    const statsigGlobal = _getStatsigGlobal();
    delete statsigGlobal.instances;
    delete statsigGlobal.firstInstance;
    const warn = jest.spyOn(Log, 'warn').mockImplementation();

    const first = new StatsigAkamaiClient('client-registry-key');
    const second = new StatsigAkamaiClient('client-registry-key');

    expect(first).not.toBe(second);
    expect(statsigGlobal.instances?.['client-registry-key']).toBe(second);
    expect(statsigGlobal.firstInstance).toBe(second);
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('multiple Statsig clients'),
    );
  });

  it('sends logged events through networkOverrideFunc in handleWithStatsig', async () => {
    const networkOverrideFunc = jest
      .fn()
      .mockResolvedValue(new Response('{"success":true}', { status: 202 }));
    const edgeKV = { getText: jest.fn().mockResolvedValue(DcsResponseString) };
    let client: StatsigAkamaiClient | undefined;

    const responseProvider = handleWithStatsig(
      (_req: unknown, c: StatsigAkamaiClient) => {
        client = c;
        return c.checkGate('a_gate', user);
      },
      {
        sdkKey: 'client-test-sdk-key',
        edgeKV,
        statsigOptions: {
          loggingEnabled: 'browser-only',
          networkConfig: {
            preventAllNetworkTraffic: false,
            networkOverrideFunc,
          },
        },
      },
    );

    await expect(responseProvider({})).resolves.toBe(true);

    expect(networkOverrideFunc).toHaveBeenCalledWith(
      expect.stringContaining('/v1/rgstr'),
      expect.anything(),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    await client?.shutdown();
  });

  it('leaves no timers or visibility listeners behind across requests with logging on', async () => {
    jest.useFakeTimers();
    try {
      const startSpy = jest.spyOn(EventLogger.prototype, 'start');
      const networkOverrideFunc = jest
        .fn()
        .mockResolvedValue(new Response('{"success":true}', { status: 202 }));
      const edgeKV = {
        getText: jest.fn().mockResolvedValue(DcsResponseString),
      };
      const responseProvider = handleWithStatsig(
        (_req: unknown, c: StatsigAkamaiClient) => c.checkGate('a_gate', user),
        {
          sdkKey: 'client-repeat-key',
          edgeKV,
          statsigOptions: {
            loggingEnabled: 'browser-only',
            networkConfig: {
              preventAllNetworkTraffic: false,
              networkOverrideFunc,
            },
          },
        },
      );

      // Three warm requests, one after another.
      await expect(responseProvider({})).resolves.toBe(true);
      await expect(responseProvider({})).resolves.toBe(true);
      await expect(responseProvider({})).resolves.toBe(true);
      expect(networkOverrideFunc).toHaveBeenCalledTimes(3);

      // A one-off quick-flush check may still be pending; once it runs,
      // nothing may be left or re-armed.
      await jest.advanceTimersByTimeAsync(1000);
      expect(jest.getTimerCount()).toBe(0);

      // A leaked visibility listener would flush or re-arm timers here.
      _notifyVisibilityChanged('background');
      _notifyVisibilityChanged('foreground');
      await jest.advanceTimersByTimeAsync(0);
      expect(jest.getTimerCount()).toBe(0);
      expect(networkOverrideFunc).toHaveBeenCalledTimes(3);
      expect(startSpy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
