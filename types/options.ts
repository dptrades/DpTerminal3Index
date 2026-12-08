/**
 * Options Types
 * Types for options trading recommendations and signals
 */

import { MultiTimeframeConfluenceResult } from './financial';

export interface OptionRecommendation {
    multiTimeframeConfluence?: MultiTimeframeConfluenceResult;
    type: 'CALL' | 'PUT' | 'WAIT';
    strike: number;
    expiry: string;
    confidence: number;
    reason: string;
    // Trade plan
    entryPrice?: number;       // Stock price to enter at
    entryCondition?: string;   // When to enter (e.g., "on pullback to $X")
    stopLoss?: number;         // Stock price stop-loss
    takeProfit1?: number;      // Conservative target
    takeProfit2?: number;      // Aggressive target
    riskReward?: string;       // Risk:Reward ratio
    maxLoss?: string;          // Estimated max loss description
    strategy?: string;         // Strategy name
    volume?: number;           // Trading volume
    openInterest?: number;     // Open interest
    iv?: number;               // Implied Volatility (0.0 to 1.0+)
    contractPrice?: number;    // Current market price of the option contract
    spreadSellStrike?: number; // The strike price to SELL if a Spread strategy is recommended
    spreadSellPrice?: number;  // The bid price of the SELL strike if available
    isUnusual?: boolean;       // True if Volume > Open Interest
    rsi?: number;              // RSI level of the underlying stock
    technicalConfirmations?: number;
    fundamentalConfirmations?: number;
    socialConfirmations?: number;
    technicalDetails?: string[];
    fundamentalDetails?: string[];
    socialDetails?: string[];
    symbol?: string;           // OSI Symbol (e.g. AAPL260320C00185000)
    putCallRatio?: number;     // Put/Call ratio based on volume
    probabilityITM?: number;    // Estimated probability of expiring ITM (0.0 to 1.0)
    dte?: number;              // Days To Expiration
    earningsDate?: string;     // Next upcoming earnings date
    optionStopLossPrice?: number;
    optionTakeProfitPrice?: number;
    positionSizingWarning?: string;
    thetaRisk?: 'HIGH' | 'MODERATE' | 'NONE';
    earningsModifier?: {
        zone: 'GREEN' | 'YELLOW' | 'RED' | 'POST_EARNINGS';
        positionSizeMultiplier: number;
        confidenceFloor: number;
        driftBonus: number;
    };
}


export interface OptionsChain {
    symbol: string;
    expirationDate: string;
    calls: OptionContract[];
    puts: OptionContract[];
}

export interface OptionContract {
    strike: number;
    lastPrice: number;
    bid: number;
    ask: number;
    volume: number;
    openInterest: number;
    impliedVolatility: number;
    inTheMoney: boolean;
}
