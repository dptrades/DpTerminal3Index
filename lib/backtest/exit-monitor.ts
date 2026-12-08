import { fetchLivePrice } from '../market-data';
import { getMarketSession } from '../refresh-utils';
import { saveToBlob, getFromBlob } from '../blob-storage';
import { localDateString } from '../localdate';
import { monitorOpenSatyTrades } from '../saty-paper-trader';
import type { ForwardTestState } from './forward-test';

const FT_PATH = 'data/forward_test.json';

interface ExitAction {
    symbol: string;
    qty: number;
    reason: string;
    price: number;
    system: 'forward_test' | 'saty_paper';
}

interface PositionSnapshot {
    symbol: string;
    qty: number;
    entryPrice: number;
    currentPrice: number;
    pnl: number;
    pnlPercent: number;
    stopLoss: number;
    scaleLevel: number;
    nextTarget: string;
    daysHeld: number;
    system: 'forward_test' | 'saty_paper';
}

export async function runExitMonitor(
    options: { execute?: boolean } = {}
): Promise<{ actions: ExitAction[]; positions: PositionSnapshot[]; summary: string }> {
    const execute = options.execute ?? false;
    const session = getMarketSession();
    const canTrade = session === 'REG'; // only execute exits during regular market hours
    const shouldTrade = canTrade && execute;

    const actions: ExitAction[] = [];
    const positionSnapshots: PositionSnapshot[] = [];
    const logs: string[] = [];
    const now = localDateString();

    // ── Forward Test Exits ──
    const ft = await getFromBlob<ForwardTestState>(FT_PATH, null as any);
    if (ft && ft.positions.length > 0) {
        let ftChanged = false;

        for (const pos of [...ft.positions]) {
            try {
                const liveData = await fetchLivePrice(pos.symbol);
                const price = (liveData as any)?.price;
                if (!price) continue;

                const atr = pos.atr || (pos.entryPrice * 0.02);

                // Only update high water mark & trailing stop during executable regular-session runs
                if (shouldTrade) {
                    if (price > pos.highWaterMark) {
                        pos.highWaterMark = price;
                        ftChanged = true;
                    }

                    if (pos.scaleLevel >= 2) {
                        const trail = pos.highWaterMark - (atr * 1.5);
                        if (trail > pos.stopLoss) {
                            pos.stopLoss = trail;
                            ftChanged = true;
                        }
                    }
                }

                // Capture position snapshot with live P&L
                const posPnl = (price - pos.entryPrice) * pos.qty;
                const posPnlPct = pos.entryPrice > 0 ? ((price - pos.entryPrice) / pos.entryPrice) * 100 : 0;
                const daysHeld = Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24));
                const scale1 = pos.entryPrice + atr;
                const scale2 = pos.entryPrice + (atr * 2);
                const nextTarget = pos.scaleLevel === 0 ? `Scale1 $${scale1.toFixed(2)}` :
                    pos.scaleLevel === 1 ? `Scale2 $${scale2.toFixed(2)}` : `Trail $${pos.stopLoss.toFixed(2)}`;

                positionSnapshots.push({
                    symbol: pos.symbol, qty: pos.qty, entryPrice: pos.entryPrice,
                    currentPrice: price, pnl: posPnl, pnlPercent: posPnlPct,
                    stopLoss: pos.stopLoss, scaleLevel: pos.scaleLevel,
                    nextTarget, daysHeld, system: 'forward_test',
                });

                if (!shouldTrade) continue;

                // Stop hit (only act during executable regular market hours)
                if (price <= pos.stopLoss) {
                    const reason = pos.scaleLevel >= 2 ? 'trail_stop' : 'stop';
                    const pnl = (pos.stopLoss - pos.entryPrice) * pos.qty;
                    ft.trades.push({
                        symbol: pos.symbol, qty: pos.qty, entryPrice: pos.entryPrice,
                        entryDate: pos.entryDate, exitPrice: pos.stopLoss, exitDate: now,
                        exitReason: reason, pnl,
                        pnlPercent: pos.entryPrice > 0 ? ((pos.stopLoss - pos.entryPrice) / pos.entryPrice) * 100 : 0,
                        holdingDays: Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24)),
                        entryScore: pos.entryScore, sector: pos.sector, source: pos.source,
                    });
                    ft.account.cash += pos.qty * pos.stopLoss;
                    ft.positions = ft.positions.filter(p => p !== pos);
                    ftChanged = true;
                    actions.push({ symbol: pos.symbol, qty: pos.qty, reason, price: pos.stopLoss, system: 'forward_test' });
                    logs.push(`FT EXIT ${pos.symbol}: ${reason} @ $${pos.stopLoss.toFixed(2)} | PnL: $${pnl.toFixed(2)}`);
                    continue;
                }

                // Scale 1
                const scale1Price = pos.entryPrice + atr;
                if (pos.scaleLevel === 0 && price >= scale1Price) {
                    const sellQty = Math.max(1, Math.floor(pos.originalQty * 0.30));
                    if (sellQty < pos.qty) {
                        const pnl = (scale1Price - pos.entryPrice) * sellQty;
                        ft.trades.push({
                            symbol: pos.symbol, qty: sellQty, entryPrice: pos.entryPrice,
                            entryDate: pos.entryDate, exitPrice: scale1Price, exitDate: now,
                            exitReason: 'scale_1', pnl,
                            pnlPercent: pos.entryPrice > 0 ? ((scale1Price - pos.entryPrice) / pos.entryPrice) * 100 : 0,
                            holdingDays: Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24)),
                            entryScore: pos.entryScore, sector: pos.sector, source: pos.source,
                        });
                        ft.account.cash += sellQty * scale1Price;
                        pos.qty -= sellQty;
                        pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice);
                        pos.scaleLevel = 1;
                        ftChanged = true;
                        actions.push({ symbol: pos.symbol, qty: sellQty, reason: 'scale_1', price: scale1Price, system: 'forward_test' });
                        logs.push(`FT SCALE1 ${pos.symbol}: sold ${sellQty} @ $${scale1Price.toFixed(2)} | stop -> breakeven`);
                    } else {
                        // Small/1-share position: cannot split, advance scaleLevel & tighten stop to breakeven
                        pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice);
                        pos.scaleLevel = 1;
                        ftChanged = true;
                        logs.push(`FT SCALE1 ${pos.symbol}: stop -> breakeven (small position, holding full qty)`);
                    }
                    continue;
                }

                // Scale 2
                const scale2Price = pos.entryPrice + (atr * 2);
                if (pos.scaleLevel === 1 && price >= scale2Price) {
                    const sellQty = Math.max(1, Math.floor(pos.originalQty * 0.30));
                    if (sellQty < pos.qty) {
                        const pnl = (scale2Price - pos.entryPrice) * sellQty;
                        ft.trades.push({
                            symbol: pos.symbol, qty: sellQty, entryPrice: pos.entryPrice,
                            entryDate: pos.entryDate, exitPrice: scale2Price, exitDate: now,
                            exitReason: 'scale_2', pnl,
                            pnlPercent: pos.entryPrice > 0 ? ((scale2Price - pos.entryPrice) / pos.entryPrice) * 100 : 0,
                            holdingDays: Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24)),
                            entryScore: pos.entryScore, sector: pos.sector, source: pos.source,
                        });
                        ft.account.cash += sellQty * scale2Price;
                        pos.qty -= sellQty;
                        pos.stopLoss = Math.max(pos.stopLoss, scale1Price);
                        pos.scaleLevel = 2;
                        ftChanged = true;
                        actions.push({ symbol: pos.symbol, qty: sellQty, reason: 'scale_2', price: scale2Price, system: 'forward_test' });
                        logs.push(`FT SCALE2 ${pos.symbol}: sold ${sellQty} @ $${scale2Price.toFixed(2)} | stop -> $${scale1Price.toFixed(2)}`);
                    } else {
                        // Small/1-share position: advance scaleLevel & activate trailing stop
                        pos.stopLoss = Math.max(pos.stopLoss, scale1Price);
                        pos.scaleLevel = 2;
                        ftChanged = true;
                        logs.push(`FT SCALE2 ${pos.symbol}: stop -> $${scale1Price.toFixed(2)} + trailing active (small position)`);
                    }
                    continue;
                }
            } catch (e) {
                console.error(`[ExitMonitor] FT check failed for ${pos.symbol}:`, e);
            }
        }

        if (ftChanged) {
            ft.positions = ft.positions.filter(p => p.qty > 0);
            await saveToBlob(FT_PATH, ft);
        }
    }

    // ── Saty 10m Paper Trades (Top Picks & Alpha Hunter CALL/PUT Lifecycle) ──
    try {
        const satyMon = await monitorOpenSatyTrades({ execute: shouldTrade });
        for (const act of satyMon.actions) {
            actions.push({
                symbol: `${act.symbol} ${act.direction}`,
                qty: 1,
                reason: act.reason,
                price: act.underlyingPrice,
                system: 'saty_paper',
            });
            logs.push(
                `SATY EXIT ${act.symbol} ${act.direction}: ${act.reason} @ $${act.underlyingPrice.toFixed(2)}${act.optionPnlPct !== null ? ` | Opt PnL: ${act.optionPnlPct >= 0 ? '+' : ''}${act.optionPnlPct.toFixed(1)}%` : ''}`
            );
        }

        for (const t of satyMon.state.openTrades) {
            const daysHeld = Math.max(0, Math.round((Date.now() - new Date(t.entryTime).getTime()) / (1000 * 3600 * 24)));
            const pnl = t.optionPnlPct !== null ? t.optionPnlPct : t.underlyingPnlPct;
            positionSnapshots.push({
                symbol: `${t.symbol} ${t.direction}`,
                qty: 1,
                entryPrice: t.entryUnderlyingPrice,
                currentPrice: t.currentUnderlyingPrice,
                pnl,
                pnlPercent: pnl,
                stopLoss: t.stopLoss,
                scaleLevel: t.reachedMidTarget ? 1 : 0,
                nextTarget: t.reachedMidTarget ? `Full $${t.fullTarget.toFixed(2)}` : `Mid $${t.midTarget.toFixed(2)}`,
                daysHeld,
                system: 'saty_paper',
            });
        }
    } catch (e) {
        console.error('[ExitMonitor] Saty paper monitor failed:', e);
    }

    const totalPnl = positionSnapshots.reduce((s, p) => s + p.pnl, 0);

    const posLines = positionSnapshots.map(p =>
        `  ${p.system === 'forward_test' ? 'FT' : 'SATY'} ${p.symbol.padEnd(10)} ${p.qty}x @ $${p.entryPrice.toFixed(2)} -> $${p.currentPrice.toFixed(2)} | ${p.pnl >= 0 ? '+' : ''}${p.system === 'forward_test' ? `$${p.pnl.toFixed(2)}` : `${p.pnlPercent.toFixed(1)}%`} (${p.pnlPercent >= 0 ? '+' : ''}${p.pnlPercent.toFixed(1)}%) | Stop:$${p.stopLoss.toFixed(2)} | Next:${p.nextTarget} | ${p.daysHeld}d`
    );

    const modeLabel = shouldTrade ? session : `${session} - prices only`;
    const summary = [
        `Exit Monitor [${modeLabel}]: ${actions.length} exit(s), ${positionSnapshots.length} positions tracked, Total P&L: ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}`,
        ...(actions.length > 0 ? logs : []),
        ...posLines,
    ].join('\n');

    console.log(`[ExitMonitor] ${summary}`);
    return { actions, positions: positionSnapshots, summary };
}
