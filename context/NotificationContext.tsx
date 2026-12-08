"use client";

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';

export interface NotificationItem {
    id: string;
    type: 'PRICE_MOVE' | 'VOLUME_SURGE' | 'RSI_EXTREME' | 'EMA_CROSS' | 'TERMINAL_CROSS' | 'VIX_SPIKE' | 'POSITION_CHANGE';
    title: string;
    message: string;
    symbol?: string;
    timestamp: string;
    read: boolean;
    severity: 'NORMAL' | 'HIGH';
    createdAt?: number;
}

interface NotificationContextProps {
    notifications: NotificationItem[];
    unreadCount: number;
    addNotification: (type: NotificationItem['type'], title: string, message: string, symbol?: string, severity?: 'NORMAL' | 'HIGH') => void;
    markAsRead: (id: string) => void;
    markAllAsRead: () => void;
    clearAll: () => void;
    requestPermission: () => void;
    permissionStatus: NotificationPermission;
}

const NotificationContext = createContext<NotificationContextProps | undefined>(undefined);

let sharedAudioCtx: AudioContext | null = null;

// Web Audio API double-chime sound synthesis (reuses singleton AudioContext)
export function playNotificationSound(severity: 'NORMAL' | 'HIGH' = 'NORMAL') {
    if (typeof window === 'undefined') return;
    try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
            sharedAudioCtx = new AudioCtx();
        }
        if (sharedAudioCtx.state === 'suspended') {
            sharedAudioCtx.resume().catch(() => {});
        }
        const audioCtx = sharedAudioCtx;
        const now = audioCtx.currentTime;

        const playChime = (time: number, freq: number, duration: number, vol: number) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, time);

            gain.gain.setValueAtTime(vol, time);
            gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

            osc.connect(gain);
            gain.connect(audioCtx.destination);

            osc.start(time);
            osc.stop(time + duration);
        };

        if (severity === 'HIGH') {
            playChime(now, 880, 0.3, 0.15);
            playChime(now + 0.1, 1046.50, 0.4, 0.15);
        } else {
            playChime(now, 587.33, 0.3, 0.1);
            playChime(now + 0.12, 880, 0.4, 0.12);
        }
    } catch (e) {
        console.warn('Failed to play notification sound:', e);
    }
}

export function NotificationProvider({ children }: { children: React.ReactNode }) {
    const [notifications, setNotifications] = useState<NotificationItem[]>([]);
    const [permissionStatus, setPermissionStatus] = useState<NotificationPermission>('default');
    const hasHydratedRef = useRef(false);
    const lastAlertedTimes = useRef<Record<string, number>>({});

    const notificationsRef = useRef<NotificationItem[]>([]);
    useEffect(() => {
        notificationsRef.current = notifications;
    }, [notifications]);

    // Hydrate notifications & read permission status on mount without unsolicited permission prompt
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const t = setTimeout(() => {
            const saved = localStorage.getItem('trader_notifications');
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (Array.isArray(parsed)) setNotifications(parsed);
                } catch (e) {
                    console.error('Failed to parse notifications from localStorage', e);
                }
            }
            hasHydratedRef.current = true;

            if ('Notification' in window) {
                setPermissionStatus(Notification.permission);
            }
        }, 0);
        return () => clearTimeout(t);
    }, []);

    // Save notifications to localStorage only after initial hydration
    useEffect(() => {
        if (typeof window !== 'undefined' && hasHydratedRef.current) {
            localStorage.setItem('trader_notifications', JSON.stringify(notifications));
        }
    }, [notifications]);

    const requestPermission = useCallback(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            Notification.requestPermission().then(status => {
                setPermissionStatus(status);
            });
        }
    }, []);

    const addNotification = useCallback((
        type: NotificationItem['type'],
        title: string,
        message: string,
        symbol?: string,
        severity: 'NORMAL' | 'HIGH' = 'NORMAL'
    ) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
        const now = Date.now();

        const isDuplicate = notificationsRef.current.some(n => {
            if (n.type !== type || n.symbol !== symbol) return false;
            const elapsedMs = now - (n.createdAt || 0);

            if (type === 'PRICE_MOVE') {
                const thisDir = message.includes('moved +') || message.includes('up') ? 'UP' : 'DOWN';
                const otherDir = n.message.includes('moved +') || n.message.includes('up') ? 'UP' : 'DOWN';
                if (thisDir === otherDir && n.severity === severity && elapsedMs < 12 * 60 * 60 * 1000) return true;
            }
            if (type === 'VOLUME_SURGE' && elapsedMs < 12 * 60 * 60 * 1000) return true;
            if (type === 'RSI_EXTREME') {
                const thisOverbought = message.toLowerCase().includes('overbought');
                const otherOverbought = n.message.toLowerCase().includes('overbought');
                if (thisOverbought === otherOverbought && elapsedMs < 60 * 60 * 1000) return true;
            }
            if (type === 'EMA_CROSS') {
                const thisDir = message.toLowerCase().includes('above') ? 'above' : 'below';
                const otherDir = n.message.toLowerCase().includes('above') ? 'above' : 'below';
                if (thisDir === otherDir && elapsedMs < 60 * 60 * 1000) return true;
            }
            if ((type === 'TERMINAL_CROSS' || type === 'VIX_SPIKE') && n.message === message && elapsedMs < 60 * 60 * 1000) {
                return true;
            }
            if (type === 'POSITION_CHANGE' && n.message === message && elapsedMs < 5 * 60 * 1000) {
                return true;
            }
            return false;
        });

        if (isDuplicate) return;

        const newNotif: NotificationItem = {
            id,
            type,
            title,
            message,
            symbol,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            read: false,
            severity,
            createdAt: now
        };

        setNotifications(prev => [newNotif, ...prev].slice(0, 100));

        const cooldownKey = `${type}-${symbol || 'global'}-${title}`;
        const lastAlertTime = lastAlertedTimes.current[cooldownKey] || 0;

        if (now - lastAlertTime > 15 * 60 * 1000) {
            lastAlertedTimes.current[cooldownKey] = now;
            playNotificationSound(severity);

            if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                try {
                    new Notification(title, {
                        body: message,
                        icon: '/favicon.ico'
                    });
                } catch (e) {
                    console.warn('Failed to show native browser notification:', e);
                }
            }
        }
    }, []);

    const markAsRead = useCallback((id: string) => {
        setNotifications(prev => prev.map(n => (n.id === id ? { ...n, read: true } : n)));
    }, []);

    const markAllAsRead = useCallback(() => {
        setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    }, []);

    const clearAll = useCallback(() => {
        setNotifications([]);
    }, []);

    const unreadCount = useMemo(
        () => notifications.filter(n => !n.read).length,
        [notifications]
    );

    const contextValue = useMemo(() => ({
        notifications,
        unreadCount,
        addNotification,
        markAsRead,
        markAllAsRead,
        clearAll,
        requestPermission,
        permissionStatus
    }), [notifications, unreadCount, addNotification, markAsRead, markAllAsRead, clearAll, requestPermission, permissionStatus]);

    return (
        <NotificationContext.Provider value={contextValue}>
            {children}
        </NotificationContext.Provider>
    );
}

export function useNotifications() {
    const context = useContext(NotificationContext);
    if (context === undefined) {
        throw new Error('useNotifications must be used within a NotificationProvider');
    }
    return context;
}
