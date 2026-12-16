/**
 * @file In-process async TaskScheduler with priority aging, disjoint resource keys, and exclusive/control lanes.
 */
import { debugLog } from "./kin_cli.js";
/**
 * In-process async task scheduler enforcing bounded concurrency, priority aging,
 * exclusive/control lanes, and disjoint resource lock keys.
 */
export class TaskScheduler {
  /**
   * Create a new TaskScheduler instance.
   * @param {object} [opts] Scheduler configuration.
   * @param {number} [opts.maxConcurrent] Maximum concurrent non-control tasks (default 3).
   */
  constructor({ maxConcurrent = 3 } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.queue = [];
    this.inFlight = new Map();
    this.busyKeys = new Set();
    this.shuttingDown = false;
    this._tickCounter = 0;
  }
/**
 * Enqueue an async task with priority aging and resource keys.
 * @param {object} opts Task descriptor (`id`, `lane`, `basePriority`, `agingRate`, `agingCap`, `keys`, `run`).
 * @returns {object} Enqueued task entry.
 */
  enqueue({ id, lane = "default", basePriority = 50, agingRate = 2, agingCap = 40, keys = [], run }) {
    const task = {
      id,
      lane,
      basePriority,
      agingRate,
      agingCap,
      keys,
      run,
      enqueuedTick: this._tickCounter
    };
    this.queue.push(task);
    return task;
  }
  /**
   * Check whether any queued or in-flight tasks remain.
   * @returns {boolean} True when work is queued or running.
   */
  hasPendingOrActive() {
    return this.queue.length > 0 || this.inFlight.size > 0;
  }
  /**
   * Evaluate whether `task` can launch right now under lane, concurrency, duplicate-ID, and lock-key rules.
   * @param {object} task Queued task entry.
   * @param {boolean} [exclusiveBlocked] True if an earlier exclusive task is waiting to drain.
   * @returns {boolean} True if task is eligible to start.
   */
  _canRun(task, exclusiveBlocked = false) {
    // Prevent duplicate task IDs from overwriting an active inFlight slot and leaking busyKeys
    if (this.inFlight.has(task.id)) return false;
    if (task.lane === "control") return true;
    for (const t of this.inFlight.values()) {
      if (t.lane === "exclusive") return false;
    }
    if (task.lane === "exclusive") return this.inFlight.size === 0;
    if (exclusiveBlocked) return false;
    let nonControlCount = 0;
    for (const t of this.inFlight.values()) {
      if (t.lane !== "control") nonControlCount++;
    }
    if (nonControlCount >= this.maxConcurrent) return false;
    // Mutual exclusion across tasks sharing any resource lock key
    for (const k of task.keys) {
      if (this.busyKeys.has(k)) return false;
    }
    return true;
  }
  /**
   * Dispatch as many ready tasks as concurrency, lane, and key constraints permit.
   * @returns {number} Number of launched tasks.
   */
  step() {
    if (this.shuttingDown) return 0;
    this._tickCounter++;
    this.queue.sort((a, b) => {
      const scoreA = a.basePriority + Math.min((this._tickCounter - a.enqueuedTick) * a.agingRate, a.agingCap);
      const scoreB = b.basePriority + Math.min((this._tickCounter - b.enqueuedTick) * b.agingRate, b.agingCap);
      return scoreB - scoreA;
    });
    let launched = 0;
    let exclusiveBlocked = false;
    const remaining = [];
    for (const task of this.queue) {
      if (this._canRun(task, exclusiveBlocked)) {
        const trackKeys = task.lane !== "control";
        if (trackKeys) for (const k of task.keys) this.busyKeys.add(k);
        const promise = Promise.resolve()
          .then(() => task.run())
          .catch((err) => debugLog("scheduler_task_err", { id: task.id, error: err?.message || String(err) }))
          .finally(() => {
            this.inFlight.delete(task.id);
            if (trackKeys) for (const k of task.keys) this.busyKeys.delete(k);
          });
        this.inFlight.set(task.id, { lane: task.lane, promise });
        launched++;
      } else {
        if (task.lane === "exclusive") exclusiveBlocked = true;
        remaining.push(task);
      }
    }
    this.queue = remaining;
    return launched;
  }
  /**
   * Wait until all in-flight tasks settle or `timeoutMs` elapses.
   * @param {number} [timeoutMs] Drain deadline in milliseconds.
   * @returns {Promise<void>}
   */
  async drain(timeoutMs = 30000) {
    this.shuttingDown = true;
    const deadline = Date.now() + timeoutMs;
    while (this.inFlight.size > 0 && Date.now() < deadline) {
      const promises = [...this.inFlight.values()].map((x) => x.promise);
      let timer = null;
      try {
        await Promise.race([
          Promise.allSettled(promises),
          new Promise((r) => { timer = setTimeout(r, Math.max(50, deadline - Date.now())); })
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
