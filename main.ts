// Sprint Sniper — entrypoint for the make.fun pumpfun-replay/v2 harness.
// The grader runs `node /bot/main.ts`; all logic lives in strategy.ts.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

runBot({
  onBatch: createStrategy(DEFAULT_PARAMS).onBatch,
});
