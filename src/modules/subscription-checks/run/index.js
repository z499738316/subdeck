import {
  runAutoTickForTestWithDeps,
  startSubscriptionChecksWithDeps,
  stopSubscriptionChecksWithDeps,
} from './auto.js';
import { runBatchWithDeps } from './batch.js';
import { purgeSubscriptionCheckData, renameSubscriptionCheckData } from './lifecycle.js';
import { runSubscriptionCheckWithDeps } from './single.js';
import { getRunWithDeps, startRunAllWithDeps } from './start.js';
import { activeNames, latestActiveRun, publicRunState } from './state.js';

export function createSubscriptionRunDomain(deps) {
  const runOne = runSubscriptionCheckWithDeps.bind(null, deps);
  const runBatch = runBatchWithDeps.bind(null, deps, runOne);
  return {
    activeNames,
    latestActiveRun,
    publicRunState,
    runSubscriptionCheck: runOne,
    startRunAll: startRunAllWithDeps.bind(null, deps, runBatch),
    getRun: getRunWithDeps.bind(null, deps),
    purgeSubscriptionCheckData,
    renameSubscriptionCheckData,
    startSubscriptionChecks: startSubscriptionChecksWithDeps.bind(null, deps, runBatch),
    stopSubscriptionChecks: stopSubscriptionChecksWithDeps.bind(null, deps),
    runAutoTickForTest: runAutoTickForTestWithDeps.bind(null, deps, runBatch),
  };
}
