import { isMarketHoliday } from './refresh-utils';

export type MarketSession = 'PRE' | 'REG' | 'POST' | 'OFF';

export interface MarketStatus {
    isOpen: boolean;
    session: MarketSession;
    description: string;
    nextOpen?: string;
}

export function getMarketStatus(now: Date = new Date()): MarketStatus {
    const estDate = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
    const day = estDate.getDay();
    const hours = estDate.getHours();
    const minutes = estDate.getMinutes();
    const timeVal = hours + minutes / 60;

    // 1. Check for Weekends or Holidays
    const isWeekend = day === 0 || day === 6;
    const isHoliday = isMarketHoliday(estDate);

    if (isWeekend || isHoliday) {
        return {
            isOpen: false,
            session: 'OFF',
            description: isHoliday ? "Market is closed for holiday." : "Market is closed for the weekend.",
            nextOpen: calculateNextOpen(estDate),
        };
    }

    // 2. Determine Session
    let session: MarketSession = 'OFF';
    let isOpen = false;
    let description = "Market is closed.";

    if (timeVal >= 9.5 && timeVal < 16) {
        session = 'REG';
        isOpen = true;
        description = "Market is open (Regular Hours).";
    } else if (timeVal >= 4 && timeVal < 9.5) {
        session = 'PRE';
        description = "Market is in Pre-Market session.";
    } else if (timeVal >= 16 && timeVal < 20) {
        session = 'POST';
        description = "Market is in After-Hours session.";
    }

    return {
        isOpen,
        session,
        description,
        nextOpen: isOpen ? undefined : calculateNextOpen(estDate),
    };
}

export function calculateNextOpen(currentEst: Date): string {
    const timeVal = currentEst.getHours() + currentEst.getMinutes() / 60;
    const currentDay = currentEst.getDay();
    const isCurrentTradingDay = currentDay !== 0 && currentDay !== 6 && !isMarketHoliday(currentEst);

    // If it is already a trading day before the 9:30 AM ET regular open, regular open is later today.
    if (isCurrentTradingDay && timeVal < 9.5) {
        const options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric' };
        return currentEst.toLocaleDateString('en-US', options);
    }

    const next = new Date(currentEst);

    // Safety break to prevent infinite loop (max 10 days)
    for (let i = 0; i < 10; i++) {
        // Move to tomorrow
        next.setDate(next.getDate() + 1);

        const day = next.getDay();
        const isWeekend = day === 0 || day === 6;
        const isHoliday = isMarketHoliday(next);

        if (!isWeekend && !isHoliday) {
            // Found the next business day
            const options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric' };
            return next.toLocaleDateString('en-US', options);
        }
    }

    return "Next Business Day";
}
