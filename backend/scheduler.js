/**
 * In-process async task scheduler (kindroid-orchestrator pattern).
 * Supports priority aging, disjoint resource locks, dedicated control lane,
 * background sync tracking, and graceful drain().
 */

export class TaskScheduler {
  constructor({ maxConcurrent = 3 } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.queue = [];
    this.inFlight = new Map();
    this.busyKeys = new Set();
    this.shuttingDown = false;
    this._tickCounter = 0;
  }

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

  hasPendingOrActive() {
    return this.queue.length > 0 || this.inFlight.size > 0;
  }

  _canRun(task) {
    if (task.lane === "control") {
      // Fast control lane bypasses worker cap and busyKeys
      return true;
    }
    if (task.lane === "exclusive") {
      return this.inFlight.size === 0;
    }
    const nonControlCount = [...this.inFlight.values()].filter((t) => t.lane !== "control").length;
    if (nonControlCount >= this.maxConcurrent) return false;
    for (const k of task.keys) {
      if (this.busyKeys.has(k)) return false;
    }
    return true;
  }

  step() {
    if (this.shuttingDown) return 0;
    this._tickCounter++;

    // Sort descending by effective priority with aging
    this.queue.sort((a, b) => {
      const scoreA = a.basePriority + Math.min((this._tickCounter - a.enqueuedTick) * a.agingRate, a.agingCap);
      const scoreB = b.basePriority + Math.min((this._tickCounter - b.enqueuedTick) * b.agingRate, b.agingCap);
      return scoreB - scoreA;
    });

    let launched = 0;
    const remaining = [];
    for (const task of this.queue) {
      if (this._canRun(task)) {
        for (const k of task.keys) this.busyKeys.add(k);
        const promise = Promise.resolve()
          .then(() => task.run())
          .finally(() => {
            this.inFlight.delete(task.id);
            for (const k of task.keys) this.busyKeys.delete(k);
          });
        this.inFlight.set(task.id, { lane: task.lane, promise });
        launched++;
      } else {
        remaining.push(task);
      }
    }
    this.queue = remaining;
    return launched;
  }

  async drain(timeoutMs = 30000) {
    this.shuttingDown = true;
    const deadline = Date.now() + timeoutMs;
    while (this.inFlight.size > 0 && Date.now() < deadline) {
      const promises = [...this.inFlight.values()].map((x) => x.promise);
      await Promise.race([
        Promise.allSettled(promises),
        new Promise((r) => setTimeout(r, Math.max(50, deadline - Date.now())))
      ]);
    }
  }
}
