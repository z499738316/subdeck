#!/usr/bin/env node
// npm run gate:test：复用判定 -> 不复用则跑 gate:dev（成功写记录）-> 串行跑全部测试步骤。
// --explain：只打印复用判定并 exit 0，不执行任何步骤。
import {
  describeReuse,
  explainGateReuse,
  GATE_TEST_STEPS,
  runGateDev,
  runSteps,
} from './lib/gate-steps.mjs';

function main(argv) {
  const cwd = process.cwd();
  const env = process.env;
  const decision = explainGateReuse({ cwd, env });
  console.log(describeReuse(decision));
  if (argv.includes('--explain')) return 0;
  if (!decision.reuse) {
    const rc = runGateDev({ cwd, env });
    if (rc !== 0) return rc;
  }
  // 测试步骤任何情况下都不跳过。
  return runSteps(GATE_TEST_STEPS, { cwd, env, label: 'gate:test' });
}

process.exitCode = main(process.argv.slice(2));
