import {
  Log,
  StatsigRuntimeMutableOptions,
  StatsigUpdateDetails,
  _getStatsigGlobal,
} from '@statsig/client-core';
import type { StatsigOptions } from '@statsig/js-on-device-eval-client';

import { StatsigServerlessClient } from '../StatsigServerlessClient';

export type {
  StatsigUser,
  FeatureGateEvaluationOptions,
} from '@statsig/client-core';

export type { StatsigOptions } from '@statsig/js-on-device-eval-client';

/**
 * The part of Akamai's EdgeKV helper library (`edgekv.js`) this client uses.
 * Pass an `EdgeKV` instance created for the namespace and group that
 * Statsig's Akamai integration writes to (group `statsig-<companyID>`).
 *
 * @see https://techdocs.akamai.com/edgekv/docs/library-helper-methods
 */
export interface EdgeKVLike {
  getText(args: {
    item: string;
    default_value?: string | null;
    timeout?: number;
  }): Promise<string | null | undefined>;
}

export type EdgeKVInitOptions = {
  /** EdgeKV item that holds the config specs. Defaults to `rulesets`. */
  item?: string;
  /**
   * Read timeout in milliseconds, passed to the EdgeKV helper. The helper
   * accepts 1 to 4000.
   */
  timeout?: number;
};

const DEFAULT_ITEM = 'rulesets';

/**
 * Statsig client for Akamai EdgeWorkers.
 *
 * Evaluates locally from the config specs that Statsig's Akamai integration
 * pushes into EdgeKV. EdgeWorkers have no `fetch`, so by default this client
 * sends nothing: event logging is disabled and all network traffic is blocked.
 * To send traffic, set `networkConfig.preventAllNetworkTraffic` to `false` and
 * provide a `networkConfig.networkOverrideFunc`.
 *
 * Create a new client for each request and initialize it with
 * {@link StatsigAkamaiClient.initializeFromEdgeKV}, so every request evaluates
 * against the latest specs. Call {@link StatsigAkamaiClient.shutdown} when the
 * request is done, to send any logged events. {@link handleWithStatsig} does
 * all of this for you.
 */
export class StatsigAkamaiClient extends StatsigServerlessClient {
  private _loggingDisabled: boolean;

  constructor(sdkKey: string, options: StatsigOptions | null = null) {
    const loggingEnabled: StatsigOptions['loggingEnabled'] =
      options?.loggingEnabled ??
      (options?.disableLogging === false ? 'browser-only' : 'disabled');

    const akamaiOptions: StatsigOptions = {
      ...options,
      loggingEnabled,
      networkConfig: {
        ...options?.networkConfig,
        preventAllNetworkTraffic:
          options?.networkConfig?.preventAllNetworkTraffic ?? true,
      },
    };
    // loggingEnabled now covers the deprecated disableLogging option. Leaving
    // both set makes the event logger warn about conflicting options.
    delete akamaiOptions.disableLogging;

    StatsigAkamaiClient._unregisterPreviousClient(sdkKey);
    super(sdkKey, akamaiOptions);

    this._loggingDisabled = loggingEnabled === 'disabled';
    this._scopeLoggerToRequest();
  }

  /**
   * Reads config specs from EdgeKV and initializes the client from them.
   * A client can be initialized once. Create a new client to load new specs.
   *
   * @param edgeKV An `EdgeKV` instance from Akamai's `edgekv.js` helper.
   * @param options The EdgeKV item to read and an optional read timeout.
   */
  async initializeFromEdgeKV(
    edgeKV: EdgeKVLike,
    options?: EdgeKVInitOptions,
  ): Promise<StatsigUpdateDetails> {
    // EdgeWorkers have no `performance`, so time with Date.now().
    const startTime = Date.now();
    const item = options?.item ?? DEFAULT_ITEM;

    const failure = (
      message: string,
      cause?: unknown,
    ): StatsigUpdateDetails => {
      if (cause === undefined) {
        Log.error(message);
      } else {
        Log.error(message, cause);
      }
      return {
        duration: Date.now() - startTime,
        source: 'Bootstrap',
        success: false,
        error: new Error(message),
        sourceUrl: null,
      };
    };

    if (!edgeKV || typeof edgeKV.getText !== 'function') {
      return failure('Invalid EdgeKV instance provided');
    }

    if (typeof item !== 'string' || item.trim().length === 0) {
      return failure('Invalid EdgeKV item provided');
    }

    // initializeSync ignores new data once the client is initialized, so a
    // second call would report success while evaluating the old specs.
    const isInitialized = () => this.loadingStatus !== 'Uninitialized';
    const alreadyInitialized = () =>
      failure(
        'StatsigAkamaiClient is already initialized. Create a new client for each request to load new specs.',
      );

    if (isInitialized()) {
      return alreadyInitialized();
    }

    let specs: string | null | undefined;
    try {
      specs = await edgeKV.getText({
        item,
        default_value: null,
        ...(typeof options?.timeout === 'number'
          ? { timeout: options.timeout }
          : {}),
      });
    } catch (error) {
      return failure(`Failed to fetch specs from EdgeKV item "${item}"`, error);
    }

    if (!specs) {
      return failure(`Failed to fetch specs from EdgeKV item "${item}"`);
    }

    // Another call may have initialized the client during the read.
    if (isInitialized()) {
      return alreadyInitialized();
    }

    this.dataAdapter.setData(specs);
    const details = this.initializeSync();

    if (!details) {
      return failure('Failed to initialize from EdgeKV specs');
    }

    // The spec store keeps no values when the payload is not valid JSON or
    // has no updates. Initialization still reports success in that case,
    // and every check would quietly return its default value.
    if (details.source === 'NoValues') {
      return failure(
        `EdgeKV item "${item}" does not contain valid config specs`,
      );
    }

    return details;
  }

  /**
   * Not supported: EdgeWorkers have no `fetch`. Use
   * {@link StatsigAkamaiClient.initializeFromEdgeKV} instead.
   */
  override initializeViaURL(url: string): Promise<StatsigUpdateDetails> {
    const message =
      'initializeViaURL is not supported on Akamai EdgeWorkers. Use initializeFromEdgeKV instead.';
    Log.error(message);
    return Promise.resolve({
      duration: 0,
      source: 'Bootstrap',
      success: false,
      error: new Error(message),
      sourceUrl: url,
    });
  }

  override updateRuntimeOptions(options: StatsigRuntimeMutableOptions): void {
    super.updateRuntimeOptions(options);

    // Same precedence as the base client: loggingEnabled wins over the
    // deprecated disableLogging.
    if (options.loggingEnabled) {
      this._loggingDisabled = options.loggingEnabled === 'disabled';
    } else if (options.disableLogging != null) {
      this._loggingDisabled = options.disableLogging;
    }
  }

  // The event logger treats EdgeWorkers as a browser, because it only
  // recognises Node and Vercel as servers. Its start() would add a page
  // visibility listener that can never be removed and schedule repeating
  // flush timers. With a client per request, both would pile up on every warm
  // request. So start() is skipped: events are queued as they are logged and
  // sent when the client is flushed or shut down at the end of the request.
  //
  // While logging is disabled the logger would also save every exposure to an
  // in-memory store that lasts across requests and is only sent if logging is
  // turned on later. Each save re-reads and rewrites up to 500 saved events,
  // which on large configs uses up the EdgeWorker's CPU and memory limits. So
  // while logging is disabled, exposures are dropped, not sent later.
  private _scopeLoggerToRequest(): void {
    const logger = this._logger;
    const enqueue = logger.enqueue.bind(logger);

    logger.start = () => {
      // Intentionally empty: see above.
    };

    logger.enqueue = (event) => {
      if (!this._loggingDisabled) {
        enqueue(event);
      }
    };
  }

  // The base client registers every client in the global __STATSIG__ registry.
  // EdgeWorkers are not detected as a server, so a client per request would
  // log a "multiple clients with the same SDK key" warning on every warm
  // request and keep the first request's client, with its specs, in memory.
  // Replace the previous request's client instead.
  private static _unregisterPreviousClient(sdkKey: string): void {
    const statsigGlobal = _getStatsigGlobal();
    const instances = statsigGlobal.instances;
    const previous = instances?.[sdkKey];
    if (!instances || !(previous instanceof StatsigAkamaiClient)) {
      return;
    }

    delete instances[sdkKey];
    if (statsigGlobal.firstInstance === previous) {
      delete statsigGlobal.firstInstance;
    }
  }
}

export type AkamaiHandler<TRequest, TResponse> = (
  request: TRequest,
  client: StatsigAkamaiClient,
) => TResponse | Promise<TResponse>;

export interface AkamaiHandlerParams {
  sdkKey: string;
  edgeKV: EdgeKVLike;
  item?: string;
  timeout?: number;
  statsigOptions?: StatsigOptions;
}

/**
 * Wraps an EdgeWorker event handler (for example `responseProvider` or
 * `onClientRequest`) so it receives an initialized client.
 *
 * Each request gets a new client, initialized from EdgeKV. Initialization
 * failures are logged and the handler still runs: checks then return their
 * default values. After the handler finishes, the client is shut down before
 * the response is returned: queued events are sent and nothing is left
 * running. With logging disabled (the default) there is nothing to send.
 *
 * @example
 * import { EdgeKV } from './edgekv.js';
 * import { handleWithStatsig } from '@statsig/serverless-client/akamai';
 *
 * const edgeKV = new EdgeKV({ namespace: 'statsig', group: 'statsig-<companyID>' });
 *
 * export const responseProvider = handleWithStatsig(
 *   (request, client) => { ... },
 *   { sdkKey: 'client-xyz', edgeKV },
 * );
 */
export function handleWithStatsig<TRequest, TResponse>(
  handler: AkamaiHandler<TRequest, TResponse>,
  params: AkamaiHandlerParams,
): (request: TRequest) => Promise<TResponse> {
  return async (request: TRequest) => {
    const client = new StatsigAkamaiClient(
      params.sdkKey,
      params.statsigOptions,
    );
    await client.initializeFromEdgeKV(params.edgeKV, {
      item: params.item,
      timeout: params.timeout,
    });

    try {
      return await handler(request, client);
    } finally {
      await client.shutdown();
    }
  };
}
