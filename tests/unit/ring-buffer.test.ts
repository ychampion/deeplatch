import { describe, expect, it } from "vitest";
import { RingBuffer } from "../../src/daemon/buffer.js";

describe("RingBuffer", () => {
  it("stores items up to capacity", () => {
    const buf = new RingBuffer<number>(3);
    buf.push(1);
    buf.push(2);
    buf.push(3);

    expect(buf.toArray()).toEqual([1, 2, 3]);
    expect(buf.size()).toBe(3);
  });

  it("evicts oldest item when capacity is exceeded", () => {
    const buf = new RingBuffer<number>(3);
    buf.push(1);
    buf.push(2);
    buf.push(3);
    buf.push(4);

    expect(buf.toArray()).toEqual([2, 3, 4]);
    expect(buf.size()).toBe(3);
  });

  it("maintains insertion order across multiple wrap-arounds", () => {
    const buf = new RingBuffer<number>(3);
    for (let i = 1; i <= 7; i += 1) {
      buf.push(i);
    }

    expect(buf.toArray()).toEqual([5, 6, 7]);
  });

  it("returns empty array when empty", () => {
    const buf = new RingBuffer<number>(5);
    expect(buf.toArray()).toEqual([]);
    expect(buf.size()).toBe(0);
  });

  it("clear resets the buffer", () => {
    const buf = new RingBuffer<number>(3);
    buf.push(1);
    buf.push(2);
    buf.clear();

    expect(buf.toArray()).toEqual([]);
    expect(buf.size()).toBe(0);
  });

  it("can be reused after clear", () => {
    const buf = new RingBuffer<number>(2);
    buf.push(1);
    buf.push(2);
    buf.clear();
    buf.push(3);

    expect(buf.toArray()).toEqual([3]);
    expect(buf.size()).toBe(1);
  });

  it("throws on non-positive capacity", () => {
    expect(() => new RingBuffer<number>(0)).toThrow();
    expect(() => new RingBuffer<number>(-1)).toThrow();
  });

  it("works with capacity of 1", () => {
    const buf = new RingBuffer<number>(1);
    buf.push(10);
    expect(buf.toArray()).toEqual([10]);
    buf.push(20);
    expect(buf.toArray()).toEqual([20]);
  });
});
