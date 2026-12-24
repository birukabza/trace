import { destroyPoolSandbox, POOL_SIZE } from "./sandbox";
import { runStore, type RunStore } from "./store";

const IDLE_MS = 120_000;
type Waiter = { runId: string; resolve: (slot: number) => void };

// The single backend process owns both the FIFO queue and its idle timers.
export class SandboxPool {
  private free: number[];
  private waiters: Waiter[] = [];
  private timers = new Map<number, NodeJS.Timeout>();

  constructor(
    private size: number,
    private database: () => RunStore,
    private destroy = destroyPoolSandbox,
  ) {
    this.free = Array.from({ length: size }, (_, index) => index + 1);
  }

  recover() {
    // Also clean up previously configured slots after a reduction in pool size.
    for (const slot of this.database().savedPoolSlots()) this.scheduleCleanup(slot);
  }

  acquire(runId: string, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const slot = this.free.shift();
    if (slot !== undefined) {
      clearTimeout(this.timers.get(slot));
      this.timers.delete(slot);
      return Promise.resolve(slot);
    }
    return new Promise<number>((resolve, reject) => {
      const waiter: Waiter = { runId, resolve };
      this.waiters.push(waiter);
      signal.addEventListener("abort", () => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) {
          this.waiters.splice(index, 1);
          reject(signal.reason ?? new Error("Run cancelled."));
        }
      }, { once: true });
    });
  }

  release(slot: number) {
    const next = this.waiters.shift();
    if (next) { next.resolve(slot); return; }
    this.free.push(slot);
    this.free.sort((a, b) => a - b);
    this.scheduleCleanup(slot);
  }

  private scheduleCleanup(slot: number) {
    const id = this.database().poolSandbox(slot);
    if (!id || this.timers.has(slot)) return;
    const timer = setTimeout(async () => {
      if (this.timers.get(slot) !== timer) return;
      this.timers.delete(slot);
      // Reserve the slot before the first await. Arrivals during destruction
      // wait in the same queue as arrivals during an experiment.
      const index = this.free.indexOf(slot);
      if (slot <= this.size && index < 0) return;
      if (index >= 0) this.free.splice(index, 1);
      try {
        if (this.database().poolSandbox(slot) === id) {
          await this.destroy(slot, id);
          this.database().forgetPoolSandbox(slot, id);
        }
      } catch {
        console.warn(`Could not confirm cleanup of sandbox slot ${slot}. Will retry when idle.`);
      } finally {
        if (index >= 0) this.release(slot);
        else this.scheduleCleanup(slot);
      }
    }, IDLE_MS);
    timer.unref();
    this.timers.set(slot, timer);
  }

  position(runId: string): number | undefined {
    const index = this.waiters.findIndex(waiter => waiter.runId === runId);
    return index >= 0 ? index + 1 : undefined;
  }
  busy() { return this.free.length === 0; }
  status() { return { size: this.size, busy: this.size - this.free.length, waiting: this.waiters.length }; }
}

const globalPool = globalThis as typeof globalThis & { tracePool?: SandboxPool };
export const pool = globalPool.tracePool ??= new SandboxPool(POOL_SIZE, runStore);
export function poolStatus() { return pool.status(); }
