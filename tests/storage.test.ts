import fs from 'fs/promises';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getFromBlob, saveToBlob, updateBlobAtomic, withStorageLock } from '@/lib/blob-storage';

const TEST_KEY = `data/.vitest_storage_${process.pid}.json`;
const TEST_FILE = path.join(process.cwd(), TEST_KEY);
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.VERCEL;
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
  await fs.rm(TEST_FILE, { force: true });
});

describe('withStorageLock & updateBlobAtomic', () => {
  it('serializes overlapping tasks for the same key and releases lock even after error', async () => {
    const order: string[] = [];

    const first = withStorageLock(TEST_KEY, async () => {
      order.push('1-start');
      await new Promise((r) => setTimeout(r, 25));
      order.push('1-end');
      return 1;
    });

    const failing = withStorageLock(TEST_KEY, async () => {
      order.push('2-fail');
      throw new Error('boom');
    });

    const third = withStorageLock(TEST_KEY, async () => {
      order.push('3-recovered');
      return 3;
    });

    expect(await first).toBe(1);
    await expect(failing).rejects.toThrow('boom');
    expect(await third).toBe(3);
    expect(order).toEqual(['1-start', '1-end', '2-fail', '3-recovered']);
  });

  it('prevents lost updates across concurrent updateBlobAtomic writers', async () => {
    interface CounterState {
      count: number;
    }

    await saveToBlob(TEST_KEY, { count: 0 } satisfies CounterState);

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        updateBlobAtomic<CounterState>(TEST_KEY, { count: 0 }, async (current) => {
          if (idx % 2 === 0) {
            await new Promise((r) => setTimeout(r, 5));
          }
          return { count: current.count + 1 };
        })
      )
    );

    const finalState = await getFromBlob<CounterState>(TEST_KEY, { count: -1 });
    expect(finalState.count).toBe(12);
  });
});
