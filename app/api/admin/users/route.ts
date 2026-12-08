import { NextResponse } from 'next/server';
import { getUsersFromCSV } from '@/lib/auth';
import { verifyAdminAuth } from '@/lib/api-auth';

/**
 * Admin API to list all registered users.
 * Requires a valid Admin API Key or Trader Access Key via 'x-admin-key' or Bearer auth.
 */
export async function GET(req: Request) {
    const authError = verifyAdminAuth(req);
    if (authError) return authError;

    try {
        const users = await getUsersFromCSV();

        return NextResponse.json({
            count: users.length,
            users,
        });
    } catch (error) {
        console.error('Admin API Error:', error);
        return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
    }
}
