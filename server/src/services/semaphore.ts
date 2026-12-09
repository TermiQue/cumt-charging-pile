export class SemaphoreQueueFullError extends Error {
  constructor(maxQueueSize: number) {
    super(`Upstream concurrency queue full (limit=${maxQueueSize})`);
    this.name = 'SemaphoreQueueFullError';
  }
}

export class AsyncSemaphore {
  private readonly maxPermits: number;
  private readonly maxQueueSize: number;
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(maxPermits: number, maxQueueSize = 240) {
    this.maxPermits = Math.max(1, maxPermits);
    this.maxQueueSize = Math.max(1, maxQueueSize);
  }

  get active(): number {
    return this.activeCount;
  }

  get queued(): number {
    return this.waitQueue.length;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.activeCount < this.maxPermits) {
      this.activeCount += 1;
      return Promise.resolve();
    }
    if (this.waitQueue.length >= this.maxQueueSize) {
      return Promise.reject(new SemaphoreQueueFullError(this.maxQueueSize));
    }
    return new Promise<void>((resolve) => {
      this.waitQueue.push(() => {
        this.activeCount += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.activeCount -= 1;
    const next = this.waitQueue.shift();
    if (next) next();
  }
}
