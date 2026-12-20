// List/watch is used for known references. Only reverse owner lookup needs a sweep
// over metadata of otherwise unrelated kinds. Share its budget across cluster connections.
const refreshPeriod = 5 * 60 * 1000;
const concurrency = 4;
type Scan = () => Promise<void>;

export class MetadataScanner {
  private readonly scans = new Set<Scan>();
  private readonly initial = new Set<Scan>();
  private readonly active = new Set<Scan>();
  private timer?: ReturnType<typeof setTimeout>;

  subscribe(scan: Scan) {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.scans.add(scan);
    this.initial.add(scan);
    this.drain();
    return () => {
      this.scans.delete(scan);
      this.initial.delete(scan);
      if (!this.scans.size) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
    };
  }

  private run(scan: Scan) {
    this.active.add(scan);
    void scan().finally(() => {
      this.active.delete(scan);
      this.drain();
    });
  }

  private drain() {
    while (this.initial.size && this.active.size < concurrency) {
      const scan = this.initial.values().next().value;
      this.initial.delete(scan);
      this.run(scan);
    }
    if (this.timer || this.initial.size || !this.scans.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.active.size < concurrency) {
        for (const scan of this.scans) {
          if (this.active.has(scan)) continue;
          this.scans.delete(scan);
          this.scans.add(scan);
          this.run(scan);
          break;
        }
      }
      this.drain();
    }, refreshPeriod / this.scans.size);
  }
}
