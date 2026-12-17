export class SemaphoreQueueFullError extends Error {
  constructor(maxQueueSize: number) {
    super(`Upstream concurrency queue full (limit=${maxQueueSize})`);
    this.name = 'SemaphoreQueueFullError';
  }
}

/**
 * O(1) 头指针队列异步信号量（消除 Array.shift 线性搬移开销）
 */
export class AsyncSemaphore {
  private readonly maxPermits: number;
  private readonly maxQueueSize: number;
  private activeCount = 0;
  private waitQueue: Array<(() => void) | undefined> = [];
  private queueHead = 0;

  constructor(maxPermits: number, maxQueueSize = 240) {
    this.maxPermits = Math.max(1, maxPermits);
    this.maxQueueSize = Math.max(1, maxQueueSize);
  }

  get active(): number {
    return this.activeCount;
  }

  get queued(): number {
    return this.waitQueue.length - this.queueHead;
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
    if (this.queued >= this.maxQueueSize) {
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
    if (this.queueHead < this.waitQueue.length) {
      const next = this.waitQueue[this.queueHead];
      this.waitQueue[this.queueHead] = undefined;
      this.queueHead += 1;
      if (this.queueHead >= 64 && this.queueHead * 2 >= this.waitQueue.length) {
        this.waitQueue = this.waitQueue.slice(this.queueHead);
        this.queueHead = 0;
      } else if (this.queueHead === this.waitQueue.length) {
        this.waitQueue.length = 0;
        this.queueHead = 0;
      }
      if (next) next();
    }
  }
}
