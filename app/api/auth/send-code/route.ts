import { NextResponse } from 'next/server';
import { createSignupToken } from '@/lib/auth';

export async function POST(req: Request) {
    try {
        const { name, email, disclaimerAccepted } = await req.json();

        const normalizedName = typeof name === 'string' ? name.trim() : '';
        const normalizedEmail = typeof email === 'string' ? email.trim() : '';

        if (
            !normalizedName ||
            normalizedName.length > 100 ||
            !normalizedEmail ||
            normalizedEmail.length > 254 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
            disclaimerAccepted !== true
        ) {
            return NextResponse.json({ error: 'Invalid or missing required fields' }, { status: 400 });
        }

        // 1. Create Stateless Signup Token
        // This token holds the user details securely (signed) to pass to the next step
        const signupToken = await createSignupToken({ email: normalizedEmail, name: normalizedName });

        // Return the token to the client so it can pass it back during key verification
        return NextResponse.json({
            success: true,
            message: 'Proceed to Access Key verification',
            signupToken
        });
    } catch (error) {
        console.error('Auth Error:', error);
        return NextResponse.json({ error: 'Failed to process request' }, { status: 500 });
    }
}
