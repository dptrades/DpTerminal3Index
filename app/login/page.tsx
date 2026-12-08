"use client";

import React, { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Eye, EyeOff, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { sanitizeNextPath } from '@/lib/auth-utils';

function LoginForm() {
    const searchParams = useSearchParams();
    const [code, setCode] = useState('');
    const [showCode, setShowCode] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const trimmed = code.trim();
        if (!trimmed) {
            setError('Please enter your access code.');
            return;
        }

        setSubmitting(true);
        setError(null);

        try {
            const res = await fetch('/api/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: trimmed }),
            });

            const data = (await res.json().catch(() => ({}))) as {
                success?: boolean;
                error?: string;
            };

            if (!res.ok || !data.success) {
                setError(data.error || `Access denied (${res.status})`);
                setSubmitting(false);
                return;
            }

            const dest = sanitizeNextPath(searchParams.get('next'));
            window.location.assign(dest);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to reach authentication service');
            setSubmitting(false);
        }
    };

    return (
        <div className="min-h-screen bg-[#0d0d1a] text-white flex items-center justify-center px-4">
            <div className="w-full max-w-md bg-[#111128] border border-gray-800 rounded-2xl shadow-2xl p-8 space-y-6">
                <div className="text-center space-y-2">
                    <div className="mx-auto w-12 h-12 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center">
                        <ShieldCheck className="w-6 h-6 text-blue-400" />
                    </div>
                    <h1 className="text-2xl font-bold tracking-tight">DP Trade Desk</h1>
                    <p className="text-xs text-gray-400">
                        Private Trading Terminal — Enter your access code to continue
                    </p>
                </div>

                {error && (
                    <div
                        role="alert"
                        className="bg-rose-900/25 border border-rose-700/60 rounded-lg px-3.5 py-2.5 text-xs text-rose-200"
                    >
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="space-y-1.5">
                        <label
                            htmlFor="access-code"
                            className="block text-xs font-semibold uppercase tracking-wider text-gray-400"
                        >
                            Access Code
                        </label>
                        <div className="relative">
                            <Lock className="w-4 h-4 text-gray-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                id="access-code"
                                type={showCode ? 'text' : 'password'}
                                value={code}
                                onChange={(e) => setCode(e.target.value)}
                                placeholder="Enter access code"
                                autoFocus
                                autoComplete="current-password"
                                disabled={submitting}
                                className="w-full bg-[#0d0d1a] border border-gray-700 focus:border-blue-500 focus:outline-none rounded-lg pl-10 pr-11 py-3 text-sm text-white placeholder-gray-600 font-mono transition"
                            />
                            <button
                                type="button"
                                onClick={() => setShowCode((v) => !v)}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 transition p-1"
                                aria-label={showCode ? 'Hide access code' : 'Show access code'}
                            >
                                {showCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                        </div>
                    </div>

                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full py-3 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-gray-700 disabled:text-gray-400 font-semibold text-sm transition flex items-center justify-center gap-2"
                    >
                        {submitting ? (
                            <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Verifying...
                            </>
                        ) : (
                            'Unlock Dashboard'
                        )}
                    </button>
                </form>

                <p className="text-[11px] text-center text-gray-500">
                    Protected session cookie (4-hour window)
                </p>
            </div>
        </div>
    );
}

export default function LoginPage() {
    return (
        <Suspense
            fallback={
                <div className="min-h-screen bg-[#0d0d1a] flex items-center justify-center">
                    <Loader2 className="w-7 h-7 text-blue-400 animate-spin" />
                </div>
            }
        >
            <LoginForm />
        </Suspense>
    );
}
