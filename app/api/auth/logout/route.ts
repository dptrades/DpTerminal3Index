import { NextResponse } from 'next/server';
import { logout } from '@/lib/auth';

export async function POST() {
    try {
        await logout();
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('[Auth] Logout Error:', error);
        return NextResponse.json({ error: 'Failed to sign out' }, { status: 500 });
    }
}
