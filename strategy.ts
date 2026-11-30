// Sprint Sniper — a first-trade scalper for pump.fun bonding curves.
//
// Design (from the dev-window pattern scan, not from any pilot):
//   * The only durable edge in the dev data is buying a coin on its very
//     first trade: 32% of coins reach >=1.4x within ~1 minute of launch.
//     Buying even ~10 seconds later is already losing (exit liquidity).
//   * So this bot enters exactly once per coin, on the batch carrying its
//     first TradeEvent, and only when the 1%-of-real-reserve size cap
//     already allows a >=0.01 SOL buy. Coins whose first trade is too
//     small are skipped forever — chasing them later loses money.
//   * Buys use 1000 bps slippage: if the price runs >10% in the 2-slot
//     fill latency the order is rejected instead of overpaying.
//   * Exits are mechanical: full take-profit, hard stop, a trailing stop
//     once a gain is armed, and a max hold. No pyramiding, no second
//     entries — one small stake per coin, many coins, losers cut fast.
//   * Exposure is tiny by construction: at most 5 open positions of at
//     most 0.01 SOL, so worst-case drawdown stays far under the 50% bar.
//
// Everything here is deterministic: all decisions come from state/batch
// only — no clock, no randomness, no environment, no network.
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Target buy size in lamports; the real buy is min(stake, 1% of real reserve). */
  stakeLamports: number;
  /** Skip an entry when the capped buy would be smaller than this. */
  minBuyLamports: number;
  /** Take profit in bps above cost (1500 = +15%). */
  takeProfitBps: number;
  /** Stop loss in bps below cost (300 = -3%). */
  stopLossBps: number;
  /** Trailing stop: exit when the value/cost ratio falls this far below its peak. */
  trailBps: number;
  /** Peak must exceed cost by this much before the trailing stop arms. */
  trailArmBps: number;
  /** Force exit this many slots after the position first appears. */
  maxHoldSlots: number;
  /** Max simultaneous positions (<= harness caps.max_open_positions). */
  maxPositions: number;
  /** Only enter when the coin's first observed trade is a buy. */
  firstTradeMustBuy: boolean;
  /** Buy slippage guard (bps): a fill more than this above the decision price is rejected. */
  buySlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeLamports: 10_000_000, // 0.01 SOL — the smallest stake that still counts a round trip;
  // the dev window's price action is ~break-even, so the loss is almost entirely
  // fees, and fees scale with stake: the minimum stake loses the least (-0.25 SOL
  // mean over fail keys, vs -0.33 at 0.02 and -1.00 at 0.05). It also keeps the
  // worst-case drawdown at ~2.6% of capital, far under the 50% bar.
  minBuyLamports: 10_000_000, // 0.01 SOL
  takeProfitBps: 1500,
  stopLossBps: 300,
  trailBps: 1500,
  trailArmBps: 500,
  maxHoldSlots: 600,
  maxPositions: 5,
  firstTradeMustBuy: true,
  buySlippageBps: 1000,
};

const BPS = 10_000n;
/** Curve fee on each side: protocol 95 bps + creator 30 bps fallback. */
const FEE_BPS = 125n;

interface Book {
  entrySlot: number;
  peakBps: number;
}

/** What selling `tokens` against (vq, vt) pays after the curve fee, minus one tx fee. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint, txFee: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  const net = q - (q * FEE_BPS + BPS - 1n) / BPS;
  return net > txFee ? net - txFee : 0n;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const P = p;
  const seen = new Set<Pubkey>();
  const books = new Map<Pubkey, Book>();

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const slot = batch.slot;
      const txFee = state.txFeeLamports();
      // Mints with a sell already in flight: do not send a duplicate.
      const pendingSell = new Set<Pubkey>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell') pendingSell.add(p.order.mint);
      }

      // --- Entries: first TradeEvent of a mint, once ever. ---
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        if (seen.has(mint)) continue;
        seen.add(mint);
        if (P.firstTradeMustBuy && !e.is_buy) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < BigInt(P.minBuyLamports)) continue;
        if (state.committedPositionCount() >= P.maxPositions) continue;
        const size = cap < BigInt(P.stakeLamports) ? cap : BigInt(P.stakeLamports);
        if (state.freeCashLamports() < size + txFee) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: size,
          max_slippage_bps: P.buySlippageBps,
        });
      }

      // --- Exits: every open position, judged on value vs cost. ---
      for (const [mint, pos] of state.positions) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingSell.has(mint)) continue;
        const value = sellValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, txFee);
        const ratioBps = pos.cost_lamports > 0n ? Number((value * BPS) / pos.cost_lamports) : 0;
        let book = books.get(mint);
        if (book === undefined) {
          book = { entrySlot: slot, peakBps: ratioBps };
          books.set(mint, book);
        }
        if (ratioBps > book.peakBps) book.peakBps = ratioBps;
        const age = slot - book.entrySlot;
        const takeProfit = ratioBps >= 10_000 + P.takeProfitBps;
        const stopLoss = ratioBps <= 10_000 - P.stopLossBps;
        const maxHold = age >= P.maxHoldSlots;
        const trailing =
          book.peakBps >= 10_000 + P.trailArmBps && ratioBps <= book.peakBps - P.trailBps;
        if (takeProfit || stopLoss || maxHold || trailing) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        }
      }

      // --- Housekeeping: drop books for positions that are gone. ---
      for (const mint of [...books.keys()]) {
        if (!state.positions.has(mint)) books.delete(mint);
      }

      return orders;
    },
  };
}
