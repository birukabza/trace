import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { SandboxPool } from "../src/lib/server/pool";
import { RunStore } from "../src/lib/server/store";

const signal = new AbortController().signal;

function setup(t: TestContext, destroy: (slot: number, id: string) => Promise<void>) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const db = new RunStore(":memory:");
  t.after(() => db.close());
  db.savePoolSandbox(1, "worker");
  return { db, pool: new SandboxPool(1, () => db, destroy) };
}

test("active work and FIFO handoffs keep the worker, reuse resets the two-minute deadline", async t => {
  const calls: string[] = [];
  const { db, pool } = setup(t, async (_, id) => { calls.push(id); });
  const first = await pool.acquire("first", signal);
  const second = pool.acquire("second", signal);
  assert.equal(pool.position("second"), 1);
  pool.release(first);
  const slot = await second;
  t.mock.timers.tick(600_000);
  pool.release(slot);
  t.mock.timers.tick(119_999);
  const third = await pool.acquire("third", signal);
  t.mock.timers.tick(120_000);
  pool.release(third);
  t.mock.timers.tick(119_999);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls, ["worker"]);
  assert.equal(db.poolSandbox(1), undefined);
  assert.equal(pool.busy(), false);
});

test("a new run waits for confirmed destruction and cancelled waiters leave the queue", async t => {
  let finish!: () => void;
  const { db, pool } = setup(t, () => new Promise<void>(resolve => { finish = resolve; }));
  pool.recover();
  t.mock.timers.tick(120_000);
  const abort = new AbortController();
  const cancelled = pool.acquire("cancelled", abort.signal);
  const next = pool.acquire("next", signal);
  abort.abort();
  await assert.rejects(cancelled, /abort/i);
  assert.equal(pool.position("next"), 1);
  assert.equal(db.poolSandbox(1), "worker");
  finish();
  assert.equal(await next, 1);
  assert.equal(db.poolSandbox(1), undefined);
  db.savePoolSandbox(1, "replacement");
  t.mock.timers.tick(240_000);
  assert.equal(db.poolSandbox(1), "replacement");
});

test("restart recovers saved slots including retired capacity and retries transient failures", async t => {
  const calls: number[] = [];
  const { db, pool } = setup(t, async slot => {
    calls.push(slot);
    if (calls.length === 1) throw new Error("provider unavailable");
  });
  db.savePoolSandbox(3, "old");
  pool.recover();
  t.mock.timers.tick(120_000);
  await setImmediate();
  assert.deepEqual(db.savedPoolSlots(), [1]);
  t.mock.timers.tick(120_000);
  await setImmediate();
  assert.deepEqual(calls, [1, 3, 1]);
  assert.deepEqual(db.savedPoolSlots(), []);
  assert.deepEqual(pool.status(), { size: 1, busy: 0, waiting: 0 });
});

test("a stale cleanup cannot erase a newer worker", async t => {
  const { db, pool } = setup(t, async () => { db.savePoolSandbox(1, "new"); });
  pool.recover();
  t.mock.timers.tick(120_000);
  await setImmediate();
  assert.equal(db.poolSandbox(1), "new");
});
