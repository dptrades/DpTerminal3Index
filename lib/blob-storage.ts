import { put, list, get } from '@vercel/blob';
import fs from 'fs/promises';
import path from 'path';

// Helper to check if Vercel Blob token is configured
export const isBlobConfigured = (): boolean => {
    // Only use Vercel Blob storage when running in production/Vercel environments.
    // Locally (localhost/dev), we use local file system storage (fs) to keep local states
    // and manual trades separate from production cloud deployments.
    return Boolean(process.env.BLOB_READ_WRITE_TOKEN) && process.env.VERCEL === '1';
};

// In-process per-pathname async mutex to serialize read-modify-write and save operations
const storageLocks = new Map<string, Promise<unknown>>();

export async function withStorageLock<T>(pathname: string, fn: () => Promise<T>): Promise<T> {
    const prev = storageLocks.get(pathname) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
        () => undefined,
        () => undefined
    );
    storageLocks.set(pathname, tail);
    try {
        return await run;
    } finally {
        if (storageLocks.get(pathname) === tail) {
            storageLocks.delete(pathname);
        }
    }
}

async function writeLocalAtomic(pathname: string, jsonString: string): Promise<string | null> {
    try {
        const localPath = path.join(process.cwd(), pathname);
        const dir = path.dirname(localPath);
        await fs.mkdir(dir, { recursive: true });
        const tmpPath = `${localPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
        await fs.writeFile(tmpPath, jsonString, 'utf-8');
        await fs.rename(tmpPath, localPath);
        console.log(`[Storage] Saved locally (atomic) to ${pathname}`);
        return `file://${localPath}`;
    } catch (e) {
        console.error(`[Storage] Local write failed for ${pathname}:`, e);
        return null;
    }
}

async function readLocal<T>(pathname: string): Promise<{ found: boolean; data?: T }> {
    try {
        const localPath = path.join(process.cwd(), pathname);
        const content = await fs.readFile(localPath, 'utf-8');
        return { found: true, data: JSON.parse(content) as T };
    } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            console.error(`[Storage] Local read failed for ${pathname}:`, e);
        }
        return { found: false };
    }
}

async function saveToBlobUnlocked(pathname: string, data: unknown): Promise<string | null> {
    const jsonString = JSON.stringify(data, null, 2);

    if (!isBlobConfigured()) {
        return writeLocalAtomic(pathname, jsonString);
    }

    try {
        const result = await put(pathname, jsonString, {
            access: 'private',
            addRandomSuffix: false,
            allowOverwrite: true,
        });
        console.log(`[Storage] Uploaded to Vercel Blob: ${pathname} -> ${result.url}`);
        return result.url;
    } catch (e) {
        console.error(`[Storage] Vercel Blob write failed for ${pathname}:`, e);
        return null;
    }
}

async function getFromBlobUnlocked<T>(pathname: string, fallback: T): Promise<T> {
    if (!isBlobConfigured()) {
        const local = await readLocal<T>(pathname);
        return local.found ? (local.data as T) : fallback;
    }

    try {
        // Paginate with prefix filter so >1,000 blobs never hides exact pathname
        let cursor: string | undefined;
        let foundUrl: string | null = null;
        do {
            const page = await list({ prefix: pathname, limit: 100, cursor });
            const match = page.blobs.find(b => b.pathname === pathname);
            if (match) {
                foundUrl = match.url;
                break;
            }
            cursor = page.hasMore ? page.cursor : undefined;
        } while (cursor);

        if (!foundUrl) {
            console.log(`[Storage] Pathname ${pathname} not found in Vercel Blob storage, returning fallback`);
            return fallback;
        }

        const result = await get(foundUrl, { access: 'private' });
        if (!result) {
            throw new Error(`Blob not found at URL: ${foundUrl}`);
        }
        const res = new Response(result.stream);
        return (await res.json()) as T;
    } catch (e) {
        console.error(`[Storage] Vercel Blob read failed for ${pathname}, using local fallback:`, e);
        const local = await readLocal<T>(pathname);
        return local.found ? (local.data as T) : fallback;
    }
}

/**
 * Saves data to Vercel Blob or atomically to local filesystem (serialized per pathname).
 */
export async function saveToBlob(pathname: string, data: unknown): Promise<string | null> {
    return withStorageLock(pathname, () => saveToBlobUnlocked(pathname, data));
}

/**
 * Reads data from Vercel Blob or local filesystem.
 */
export async function getFromBlob<T>(pathname: string, fallback: T): Promise<T> {
    return getFromBlobUnlocked(pathname, fallback);
}

/**
 * Performs a serialized read-modify-write update on a JSON blob/file.
 */
export async function updateBlobAtomic<T>(
    pathname: string,
    fallback: T,
    updater: (current: T) => T | Promise<T>
): Promise<T> {
    return withStorageLock(pathname, async () => {
        const current = await getFromBlobUnlocked(pathname, fallback);
        const updated = await updater(current);
        await saveToBlobUnlocked(pathname, updated);
        return updated;
    });
}
