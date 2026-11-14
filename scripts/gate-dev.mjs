#!/usr/bin/env node
// npm run gate:dev：串行执行 GATE_DEV_STEPS，全部成功且运行前后指纹一致时写 .tmp-gate-dev.json。
import { runGateDev } from './lib/gate-steps.mjs';

process.exitCode = runGateDev({ cwd: process.cwd(), env: process.env });
