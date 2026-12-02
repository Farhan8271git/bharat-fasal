import test from "node:test";
import assert from "node:assert/strict";
import { createMandiService } from "../../src/modules/mandi/mandi.service.js";

const createMockDependencies = (overrides = {}) => ({
  fetchData: async () => ({
    records: [],
  }),
  getMemoryCache: () => null,
  setMemoryCache: () => {},
  getFileCache: async () => null,
  setFileCache: async () => {},
  updatePriceHistory: async () => {},
  ...overrides,
});

const createMandiRecord = (overrides = {}) => ({
  commodity: "Wheat",
  market: "Lucknow",
  variety: "Local",
  grade: "FAQ",
  district: "Lucknow",
  state: "Uttar Pradesh",
  min_price: "2200",
  max_price: "2600",
  modal_price: "2400",
  arrival_date: "01/12/2026",
  ...overrides,
});

const createMandiResponse = (records = [createMandiRecord()]) => ({
  total: records.length,
  count: records.length,
  records,
});

const createDeferred = () => {
  let resolve;
  let reject;

  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return {
    promise,
    resolve,
    reject,
  };
};

test("returns fresh memory cache without calling government API", async () => {
  const cachedData = {
    records: [
      createMandiRecord(),
      createMandiRecord({
        commodity: "Rice",
        market: "Kanpur",
      }),
    ],
  };

  let apiCallCount = 0;

  const dependencies = createMockDependencies({
    fetchData: async () => {
      apiCallCount += 1;
      return createMandiResponse();
    },
    getMemoryCache: () => ({
      data: cachedData,
      isFresh: true,
    }),
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(1);

  assert.equal(result.cacheSource, "memory");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].commodity, "Wheat");
  assert.equal(result.count, 1);
  assert.equal(result.limit, 1);
  assert.equal(apiCallCount, 0);
});

test("fetches government data and normalizes API records", async () => {
  let memoryCacheUpdated = false;
  let historyUpdated = false;
  let fileCacheUpdated = false;

  const dependencies = createMockDependencies({
    fetchData: async () =>
      createMandiResponse([
        createMandiRecord({
          commodity: undefined,
          Commodity: "Wheat",
          modal_price: "2450",
        }),
      ]),
    setMemoryCache: (data) => {
      memoryCacheUpdated = true;
      assert.equal(data.records[0].commodity, "Wheat");
      assert.equal(data.records[0].modalPrice, "2450");
    },
    updatePriceHistory: async () => {
      historyUpdated = true;
    },
    setFileCache: async () => {
      fileCacheUpdated = true;
    },
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(10);

  assert.equal(result.cacheSource, "government-api");
  assert.equal(result.records[0].commodity, "Wheat");
  assert.equal(result.records[0].modalPrice, "2450");
  assert.equal(memoryCacheUpdated, true);
  assert.equal(historyUpdated, true);
  assert.equal(fileCacheUpdated, true);
});

test("uses stale memory cache when government API fails", async () => {
  const staleData = {
    records: [
      createMandiRecord(),
      createMandiRecord({
        commodity: "Rice",
      }),
    ],
  };

  const dependencies = createMockDependencies({
    fetchData: async () => {
      throw new Error("Government API unavailable");
    },
    getMemoryCache: () => ({
      data: staleData,
      isFresh: false,
    }),
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(1);

  assert.equal(result.cacheSource, "memory-stale");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].commodity, "Wheat");
  assert.equal(result.count, 1);
});

test("uses file cache when government API and memory cache are unavailable", async () => {
  const fileCache = {
    records: [
      createMandiRecord(),
      createMandiRecord({
        commodity: "Rice",
      }),
    ],
  };

  const dependencies = createMockDependencies({
    fetchData: async () => {
      throw new Error("Government API unavailable");
    },
    getMemoryCache: () => null,
    getFileCache: async () => fileCache,
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(1);

  assert.equal(result.cacheSource, "file");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].commodity, "Wheat");
  assert.equal(result.count, 1);
});

test("throws a 503 error when all data sources are unavailable", async () => {
  const dependencies = createMockDependencies({
    fetchData: async () => {
      throw new Error("Government API unavailable");
    },
    getMemoryCache: () => null,
    getFileCache: async () => null,
  });

  const { getMandiPrices } = createMandiService(dependencies);

  await assert.rejects(
    () => getMandiPrices(10),
    (error) => {
      assert.equal(error.statusCode, 503);
      assert.equal(error.isOperational, true);
      assert.equal(
        error.message,
        "Mandi price service is temporarily unavailable"
      );
      assert.ok(error.cause instanceof Error);

      return true;
    }
  );
});

test("deduplicates concurrent requests with the same limit", async () => {
  const deferred = createDeferred();
  let apiCallCount = 0;

  const dependencies = createMockDependencies({
    fetchData: () => {
      apiCallCount += 1;
      return deferred.promise;
    },
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const firstRequest = getMandiPrices(10);
  const secondRequest = getMandiPrices(10);
  const thirdRequest = getMandiPrices(10);

  assert.equal(apiCallCount, 1);

  deferred.resolve(createMandiResponse());

  const results = await Promise.all([
    firstRequest,
    secondRequest,
    thirdRequest,
  ]);

  assert.equal(apiCallCount, 1);

  for (const result of results) {
    assert.equal(result.cacheSource, "government-api");
    assert.equal(result.records.length, 1);
  }
});

test("allows independent concurrent requests with different limits", async () => {
  const requests = new Map();
  let apiCallCount = 0;

  const dependencies = createMockDependencies({
    fetchData: (limit) => {
      apiCallCount += 1;

      const deferred = createDeferred();
      requests.set(limit, deferred);

      return deferred.promise;
    },
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const firstRequest = getMandiPrices(5);
  const secondRequest = getMandiPrices(10);

  assert.equal(apiCallCount, 2);
  assert.ok(requests.has(5));
  assert.ok(requests.has(10));

  requests.get(5).resolve(
    createMandiResponse([
      createMandiRecord(),
    ])
  );

  requests.get(10).resolve(
    createMandiResponse([
      createMandiRecord(),
      createMandiRecord({
        commodity: "Rice",
      }),
    ])
  );

  const [firstResult, secondResult] = await Promise.all([
    firstRequest,
    secondRequest,
  ]);

  assert.equal(firstResult.limit, 5);
  assert.equal(secondResult.limit, 10);
  assert.equal(firstResult.records.length, 1);
  assert.equal(secondResult.records.length, 2);
});

test("returns API data when history and file persistence fail", async () => {
  const dependencies = createMockDependencies({
    fetchData: async () => createMandiResponse(),
    updatePriceHistory: async () => {
      throw new Error("History storage unavailable");
    },
    setFileCache: async () => {
      throw new Error("File storage unavailable");
    },
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(10);

  assert.equal(result.cacheSource, "government-api");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].commodity, "Wheat");
});

test("uses file cache when government API response is invalid", async () => {
  const fileCache = {
    records: [
      createMandiRecord(),
    ],
  };

  const dependencies = createMockDependencies({
    fetchData: async () => ({
      records: "invalid",
    }),
    getMemoryCache: () => null,
    getFileCache: async () => fileCache,
  });

  const { getMandiPrices } = createMandiService(dependencies);

  const result = await getMandiPrices(10);

  assert.equal(result.cacheSource, "file");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].commodity, "Wheat");
});

test("allows a new request after a previous request fails", async () => {
  let apiCallCount = 0;

  const dependencies = createMockDependencies({
    fetchData: async () => {
      apiCallCount += 1;

      if (apiCallCount === 1) {
        throw new Error("Temporary API failure");
      }

      return createMandiResponse();
    },
    getMemoryCache: () => null,
    getFileCache: async () => null,
  });

  const { getMandiPrices } = createMandiService(dependencies);

  await assert.rejects(
    () => getMandiPrices(10),
    (error) => error.statusCode === 503
  );

  const result = await getMandiPrices(10);

  assert.equal(apiCallCount, 2);
  assert.equal(result.cacheSource, "government-api");
  assert.equal(result.records.length, 1);
});