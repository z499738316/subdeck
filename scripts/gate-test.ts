#!/usr/bin/env node
// npm run gate:test：打印 gate:dev / gate:test 两级复用判定；test 级不复用时跑 gate:dev（可复用）
// + test/test:web/e2e，全量输出 tee 到 .quality/logs；全部成功且工作区干净时写 .tmp-gate-test.json。
// --explain：只打印两级判定并 exit 0，不执行步骤、不写记录、不建日志。
import {
  describeReuse,
  explainGateReuse,
  GATE_TEST_STEPS,
  runGateDev,
  runSteps,
} from './lib/gate-steps.ts';
import { describeTestReuse, explainGateTestReuse, openGateTestRun } from './lib/gate-test-run.ts';

function main(argv: string[]): number {
  const cwd = process.cwd();
  const env = process.env;
  const dev = explainGateReuse({ cwd, env });
  console.log(describeReuse(dev));
  const test = explainGateTestReuse({ cwd, env });
  console.log(describeTestReuse(test));
  if (argv.includes('--explain') || test.reuse) return 0;
  const run = openGateTestRun({ cwd, env });
  if (!dev.reuse) {
    const devRc = runGateDev({ cwd, env, log: run.log, tee: run.logPath });
    if (devRc !== 0) return devRc;
  }
  // 测试步骤任何情况下都不跳过；复用只发生在进入本函数之前。
  const rc = runSteps(GATE_TEST_STEPS, {
    cwd,
    env,
    label: 'gate:test',
    log: run.log,
    tee: run.logPath,
  });
  return rc === 0 ? run.finish() : rc;
}

process.exitCode = main(process.argv.slice(2));
