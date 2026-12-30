/**
 * Runs work one after another, in the order it was asked for. Two saves of
 * one file would otherwise race in the backend, where the older of them can
 * come last.
 */
export class InTurn {
  private last: Promise<unknown> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.last.then(work);
    this.last = result.catch(() => undefined);
    return result;
  }
}
