import { _performanceNowSafe } from '../PerformanceNowSafe';

describe('_performanceNowSafe', () => {
  const originalPerformance = globalThis.performance;

  const setPerformance = (value: unknown) => {
    Object.defineProperty(globalThis, 'performance', {
      value,
      configurable: true,
      writable: true,
    });
  };

  afterEach(() => {
    setPerformance(originalPerformance);
    jest.restoreAllMocks();
  });

  it('uses performance.now when it exists', () => {
    setPerformance({ now: () => 123.45 });

    expect(_performanceNowSafe()).toBe(123.45);
  });

  it('falls back to Date.now when performance is missing', () => {
    setPerformance(undefined);
    jest.spyOn(Date, 'now').mockReturnValueOnce(1000);

    expect(_performanceNowSafe()).toBe(1000);
  });

  it('falls back to Date.now when performance.now is missing', () => {
    setPerformance({});
    jest.spyOn(Date, 'now').mockReturnValueOnce(2000);

    expect(_performanceNowSafe()).toBe(2000);
  });
});
