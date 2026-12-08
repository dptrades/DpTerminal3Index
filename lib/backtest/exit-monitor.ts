import { fetchLivePrice } from '../market-data';
import { getPositions, submitMarketSell } from '../alpaca-trading';
import { getMarketSession } from '../refresh-utils';
import { saveToBlob, getFromBlob } from '../blob-storage';
import { localDateString } from '../localdate';
import type { ForwardTestState } from './forward-test';
import type { AlpacaPaperState } from './alpaca-paper';

const FT_PATH = 'data/forward_test.json';
const AP_PATH = 'data/alpaca_paper_test.json';

interface ExitAction {
    symbol: string;
    qty: number;
    reason: string;
    price: number;
    system: 'forward_test' | 'alpaca';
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
    system: 'forward_test' | 'alpaca';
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

    // ── Alpaca Paper Exits ──
    const ap = await getFromBlob<AlpacaPaperState>(AP_PATH, null as any);
    if (ap && ap.positions.length > 0) {
        let apChanged = false;
        const alpacaQtyMap = new Map<string, number>();

        if (shouldTrade) {
            const liveAlpacaPositions = await getPositions();
            for (const p of liveAlpacaPositions) {
                const qtyNum = Math.floor(parseFloat(p.qty));
                if (Number.isFinite(qtyNum) && qtyNum > 0) {
                    alpacaQtyMap.set(p.symbol, qtyNum);
                }
            }
        }

        for (const pos of [...ap.positions]) {
            try {
                const liveData = await fetchLivePrice(pos.symbol);
                const price = (liveData as any)?.price;
                if (!price) continue;

                const atr = pos.atr || (pos.entryPrice * 0.02);

                if (shouldTrade) {
                    if (price > pos.highWaterMark) {
                        pos.highWaterMark = price;
                        apChanged = true;
                    }

                    if (pos.scaleLevel >= 2) {
                        const trail = pos.highWaterMark - (atr * 1.5);
                        if (trail > pos.stopLoss) {
                            pos.stopLoss = trail;
                            apChanged = true;
                        }
                    }
                }

                // Capture Alpaca position snapshot
                const apPnl = (price - pos.entryPrice) * pos.qty;
                const apPnlPct = pos.entryPrice > 0 ? ((price - pos.entryPrice) / pos.entryPrice) * 100 : 0;
                const apDaysHeld = Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24));
                const apScale1 = pos.entryPrice + atr;
                const apScale2 = pos.entryPrice + (atr * 2);
                const apNextTarget = pos.scaleLevel === 0 ? `Scale1 $${apScale1.toFixed(2)}` :
                    pos.scaleLevel === 1 ? `Scale2 $${apScale2.toFixed(2)}` : `Trail $${pos.stopLoss.toFixed(2)}`;

                positionSnapshots.push({
                    symbol: pos.symbol, qty: pos.qty, entryPrice: pos.entryPrice,
                    currentPrice: price, pnl: apPnl, pnlPercent: apPnlPct,
                    stopLoss: pos.stopLoss, scaleLevel: pos.scaleLevel,
                    nextTarget: apNextTarget, daysHeld: apDaysHeld, system: 'alpaca',
                });

                if (!shouldTrade) continue;

                let exitReason: string | null = null;
                let sellQty = pos.qty;
                let exitPrice = price;
                let isPartial = false;
                let newStop = pos.stopLoss;

                if (price <= pos.stopLoss) {
                    exitReason = pos.scaleLevel >= 2 ? 'trail_stop' : 'stop';
                    exitPrice = pos.stopLoss;
                } else if (pos.scaleLevel === 0 && price >= pos.entryPrice + atr) {
                    const candidateQty = Math.max(1, Math.floor(pos.originalQty * 0.30));
                    if (candidateQty < pos.qty) {
                        sellQty = candidateQty;
                        exitReason = 'scale_1'; isPartial = true;
                        exitPrice = pos.entryPrice + atr;
                        newStop = Math.max(pos.stopLoss, pos.entryPrice);
                    } else {
                        pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice);
                        pos.scaleLevel = 1;
                        apChanged = true;
                        logs.push(`AP SCALE1 ${pos.symbol}: stop -> breakeven (small position, holding full qty)`);
                    }
                } else if (pos.scaleLevel === 1 && price >= pos.entryPrice + (atr * 2)) {
                    const candidateQty = Math.max(1, Math.floor(pos.originalQty * 0.30));
                    if (candidateQty < pos.qty) {
                        sellQty = candidateQty;
                        exitReason = 'scale_2'; isPartial = true;
                        exitPrice = pos.entryPrice + (atr * 2);
                        newStop = Math.max(pos.stopLoss, pos.entryPrice + atr);
                    } else {
                        pos.stopLoss = Math.max(pos.stopLoss, pos.entryPrice + atr);
                        pos.scaleLevel = 2;
                        apChanged = true;
                        logs.push(`AP SCALE2 ${pos.symbol}: stop -> $${(pos.entryPrice + atr).toFixed(2)} + trailing active (small position)`);
                    }
                }

                if (exitReason) {
                    const brokerQty = alpacaQtyMap.get(pos.symbol) || 0;
                    if (brokerQty <= 0) {
                        console.warn(`[ExitMonitor] Skipping sell for ${pos.symbol}: no open Alpaca position`);
                        logs.push(`AP SKIP ${pos.symbol}: no open Alpaca position found`);
                        continue;
                    }
                    sellQty = Math.min(sellQty, brokerQty);
                    if (sellQty <= 0) continue;
                    if (sellQty >= pos.qty) isPartial = false;

                    const clientOrderId = `em-${pos.symbol}-${exitReason}-${now}-s${pos.scaleLevel}`.slice(0, 48);
                    const order = await submitMarketSell(pos.symbol, sellQty, clientOrderId);
                    if (!order) {
                        logs.push(`AP SELL FAILED ${pos.symbol}: Alpaca rejected/failed sell of ${sellQty}`);
                        continue;
                    }

                    const fillPrice = order.filled_avg_price ? parseFloat(order.filled_avg_price) : exitPrice;
                    alpacaQtyMap.set(pos.symbol, brokerQty - sellQty);

                    const pnl = (fillPrice - pos.entryPrice) * sellQty;
                    ap.trades.push({
                        symbol: pos.symbol, qty: sellQty, entryPrice: pos.entryPrice,
                        entryDate: pos.entryDate, exitPrice: fillPrice, exitDate: now,
                        exitReason, pnl,
                        pnlPercent: pos.entryPrice > 0 ? ((fillPrice - pos.entryPrice) / pos.entryPrice) * 100 : 0,
                        holdingDays: Math.round((Date.now() - new Date(pos.entryDate).getTime()) / (1000 * 3600 * 24)),
                        entryScore: pos.entryScore, sector: pos.sector, source: pos.source,
                        alpacaFillPrice: fillPrice, slippage: Math.abs(fillPrice - exitPrice),
                    });

                    ap.account.cash += sellQty * fillPrice;

                    if (isPartial) {
                        pos.qty -= sellQty;
                        pos.stopLoss = newStop;
                        pos.scaleLevel += 1;
                    } else {
                        ap.positions = ap.positions.filter(p => p !== pos);
                    }
                    apChanged = true;
                    actions.push({ symbol: pos.symbol, qty: sellQty, reason: exitReason, price: fillPrice, system: 'alpaca' });
                    logs.push(`AP ${exitReason.toUpperCase()} ${pos.symbol}: ${sellQty} @ $${fillPrice.toFixed(2)} | PnL: $${pnl.toFixed(2)}`);
                }
            } catch (e) {
                console.error(`[ExitMonitor] AP check failed for ${pos.symbol}:`, e);
            }
        }

        if (apChanged) {
            ap.positions = ap.positions.filter(p => p.qty > 0);
            await saveToBlob(AP_PATH, ap);
        }
    }

    const totalPnl = positionSnapshots.reduce((s, p) => s + p.pnl, 0);

    const posLines = positionSnapshots.map(p =>
        `  ${p.system === 'forward_test' ? 'FT' : 'AP'} ${p.symbol.padEnd(5)} ${p.qty}x @ $${p.entryPrice.toFixed(2)} -> $${p.currentPrice.toFixed(2)} | ${p.pnl >= 0 ? '+' : ''}$${p.pnl.toFixed(2)} (${p.pnlPercent >= 0 ? '+' : ''}${p.pnlPercent.toFixed(1)}%) | Stop:$${p.stopLoss.toFixed(2)} | Next:${p.nextTarget} | ${p.daysHeld}d`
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
