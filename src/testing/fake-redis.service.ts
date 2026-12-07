/**
 * In-memory stand-in for RedisService in tests. `withLock` runs callers with
 * the same key one after another, like the Redis lock does.
 */
export class FakeRedisService {
  private store = new Map<string, string>();
  private chains = new Map<string, Promise<unknown>>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    this.chains.set(key, run.catch(() => undefined));
    return run;
  }

  async hit(): Promise<number> {
    return 1;
  }

  async count(): Promise<number> {
    return 0;
  }

  clear() {
    this.store.clear();
    this.chains.clear();
  }
}
