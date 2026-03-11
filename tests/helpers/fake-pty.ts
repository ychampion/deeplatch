import type { Disposable, PtyLike } from "../../src/daemon/session.js";

export class FakePty implements PtyLike {
  public readonly pid = 42;
  public readonly writes: string[] = [];
  public readonly killSignals: Array<string | undefined> = [];

  protected readonly dataListeners = new Set<(data: string) => void>();
  protected readonly exitListeners = new Set<(event: { exitCode: number; signal: number }) => void>();

  public write(data: string): void {
    this.writes.push(data);
  }

  public kill(signal?: string): void {
    this.killSignals.push(signal);
    this.emitExit(143, 15);
  }

  public onData(callback: (data: string) => void): Disposable {
    this.dataListeners.add(callback);
    return {
      dispose: () => {
        this.dataListeners.delete(callback);
      },
    };
  }

  public onExit(callback: (event: { exitCode: number; signal: number }) => void): Disposable {
    this.exitListeners.add(callback);
    return {
      dispose: () => {
        this.exitListeners.delete(callback);
      },
    };
  }

  public emitData(data: string): void {
    for (const listener of this.dataListeners) {
      listener(data);
    }
  }

  public emitExit(exitCode = 0, signal = 0): void {
    for (const listener of this.exitListeners) {
      listener({ exitCode, signal });
    }
  }
}
