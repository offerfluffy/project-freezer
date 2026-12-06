/**
 * Fixed-size FIFO queue for packets the device could not deliver yet (LAB 08).
 * When full, the oldest packet is dropped: memory on a real device is limited,
 * and the newest readings matter most for the live status.
 */
export class RingBuffer<T> {
  private items: T[] = [];
  dropped = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('capacity must be a positive integer');
  }

  get size(): number {
    return this.items.length;
  }

  /** Adds an item; returns the oldest one if it had to be dropped to make room. */
  push(item: T): T | undefined {
    let evicted: T | undefined;
    if (this.items.length === this.capacity) {
      evicted = this.items.shift();
      this.dropped += 1;
    }
    this.items.push(item);
    return evicted;
  }

  /** The oldest item, which is sent first. */
  peek(): T | undefined {
    return this.items[0];
  }

  shift(): T | undefined {
    return this.items.shift();
  }
}
