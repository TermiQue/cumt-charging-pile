/**
 * 固定容量 LRU 缓存（基于 JS Map 插入有序特性，O(1) 读写淘汰，杜绝内存泄漏与 O(N) 扫描风暴）
 */
export class BoundedLruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = Math.max(16, maxSize);
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * 有界容量 + TTL 过期缓存：超出容量上限时 O(1) 淘汰最旧条目，避免高并发泛洪下全表扫描风暴。
 */
export class BoundedTtlMap<K, V> {
  private readonly map = new Map<K, { value: V; expiresAt: number }>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = Math.max(32, maxSize);
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K, now = Date.now()): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: K, value: V, ttlMs: number, now = Date.now()): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      // 最多顺手清理前 8 个已过期条目，若仍满则 O(1) 淘汰最旧键，避免 O(N) 扫描风暴
      let checked = 0;
      for (const [k, entry] of this.map.entries()) {
        if (entry.expiresAt <= now || this.map.size >= this.maxSize) {
          this.map.delete(k);
        }
        checked += 1;
        if (this.map.size < this.maxSize || checked >= 8) break;
      }
    }
    this.map.set(key, { value, expiresAt: now + ttlMs });
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}
