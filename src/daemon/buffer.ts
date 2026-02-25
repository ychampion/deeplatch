export class RingBuffer<T> {
  private readonly capacity: number;
  private readonly values: Array<T | undefined>;
  private head = 0;
  private length = 0;

  public constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error("capacity must be a positive integer");
    }

    this.capacity = capacity;
    this.values = new Array<T | undefined>(capacity);
  }

  public push(value: T): void {
    const tail = (this.head + this.length) % this.capacity;
    this.values[tail] = value;

    if (this.length < this.capacity) {
      this.length += 1;
      return;
    }

    this.head = (this.head + 1) % this.capacity;
  }

  public toArray(): T[] {
    const output: T[] = [];

    for (let index = 0; index < this.length; index += 1) {
      const current = this.values[(this.head + index) % this.capacity];
      if (current !== undefined) {
        output.push(current);
      }
    }

    return output;
  }

  public clear(): void {
    this.values.fill(undefined);
    this.head = 0;
    this.length = 0;
  }

  public size(): number {
    return this.length;
  }
}
