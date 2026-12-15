import fetchMock from 'jest-fetch-mock';
import { InitResponseStableIDString } from 'statsig-test-helpers';

import StatsigClient from '../StatsigClient';

describe('StatsigClient', () => {
  let client: StatsigClient;

  beforeAll(async () => {
    fetchMock.enableMocks();
    fetchMock.mockResponse('{}');

    client = new StatsigClient('client-key', { userID: '' });
    client.initializeSync();

    client.getExperiment('');
  });

  it('calls /initialize', () => {
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        'https://featureassets.org/v1/initialize?k=client-key&st=javascript-client',
      ),
      expect.any(Object),
    );
  });
  it.each(['init-v1', 'init-v2'])(
    'keeps the value and skips the automatic exposure for %s',
    async (format) => {
      const sdk = new StatsigClient('client-policy-test-' + format, {
        userID: 'a-user',
        customIDs: { stableID: 'a-stable-id' },
      });
      const bootstrap = JSON.parse(InitResponseStableIDString);
      bootstrap.hash_used = 'none';
      bootstrap.response_format = format;
      const value =
        format === 'init-v2'
          ? { v: true, r: 'rollout' }
          : {
              value: true,
              rule_id: 'rollout',
              secondary_exposures: [],
              id_type: 'userID',
            };
      bootstrap.feature_gates = {
        quiet: { ...value, name: 'quiet', skip_exposure: true },
        normal: { ...value, name: 'normal' },
      };
      sdk.dataAdapter.setData(JSON.stringify(bootstrap));
      sdk.initializeSync({ disableBackgroundCacheRefresh: true });
      fetchMock.mockClear();
      expect(sdk.checkGate('quiet')).toBe(true);
      expect(sdk.checkGate('normal')).toBe(true);
      await sdk.shutdown();
      const gates = fetchMock.mock.calls
        .filter(([url]) => String(url).includes('/rgstr'))
        .flatMap(([, init]) => JSON.parse(String(init?.body)).events)
        .filter((event) => event.eventName === 'statsig::gate_exposure')
        .map((event) => event.metadata.gate);
      expect(gates).toEqual(['normal']);
    },
  );
});
