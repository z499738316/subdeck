import { escapeHtml } from './ui.js';

function splitLines(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lcsDiff(a, b, maxCells = 4_000_000) {
  // 裁剪公共前后缀，显著降低常见场景的计算量
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const ops = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'equal', line: a[i] });

  let adds = 0;
  let dels = 0;
  let truncated = false;

  if (aMid.length * bMid.length <= maxCells) {
    const n = aMid.length;
    const m = bMid.length;
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          aMid[i] === bMid[j]
            ? dp[(i + 1) * width + (j + 1)] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({ type: 'equal', line: aMid[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ type: 'del', line: aMid[i] });
        dels += 1;
        i += 1;
      } else {
        ops.push({ type: 'add', line: bMid[j] });
        adds += 1;
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', line: aMid[i] });
      dels += 1;
      i += 1;
    }
    while (j < m) {
      ops.push({ type: 'add', line: bMid[j] });
      adds += 1;
      j += 1;
    }
  } else {
    truncated = true;
    for (const line of aMid) {
      ops.push({ type: 'del', line });
      dels += 1;
    }
    for (const line of bMid) {
      ops.push({ type: 'add', line });
      adds += 1;
    }
  }

  for (let i = a.length - suffix; i < a.length; i += 1) {
    ops.push({ type: 'equal', line: a[i] });
  }

  return { ops, adds, dels, truncated, changed: adds + dels > 0 };
}

function collapse(ops) {
  const rows = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type !== 'equal') {
      rows.push(ops[i]);
      i += 1;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j].type === 'equal') j += 1;
    const run = ops.slice(i, j);
    if (run.length > 8) {
      rows.push(run[0], run[1]);
      rows.push({ type: 'gap', count: run.length - 4 });
      rows.push(run[run.length - 2], run[run.length - 1]);
    } else {
      rows.push(...run);
    }
    i = j;
  }
  return rows;
}

const MAX_ROWS = 600;

export function renderDiff(oldText, newText) {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const diff = lcsDiff(oldLines, newLines);

  if (!diff.changed) {
    return {
      html: '<div class="diff-empty">内容与当前版本一致</div>',
      adds: 0,
      dels: 0,
    };
  }

  const rows = collapse(diff.ops);
  const out = [];
  let oldNo = 1;
  let newNo = 1;
  let shown = 0;
  let limited = false;

  for (const row of rows) {
    if (row.type === 'gap') {
      oldNo += row.count;
      newNo += row.count;
      out.push(`<div class="diff-row gap"><span class="diff-no"></span><span class="diff-no"></span><span class="diff-sign"></span><span class="diff-text">… 其余 ${row.count} 行未变化 …</span></div>`);
      continue;
    }
    if (shown >= MAX_ROWS) {
      limited = true;
      break;
    }
    shown += 1;
    if (row.type === 'equal') {
      out.push(
        `<div class="diff-row equal"><span class="diff-no">${oldNo}</span><span class="diff-no">${newNo}</span><span class="diff-sign"> </span><span class="diff-text">${escapeHtml(row.line)}</span></div>`
      );
      oldNo += 1;
      newNo += 1;
    } else if (row.type === 'del') {
      out.push(
        `<div class="diff-row del"><span class="diff-no">${oldNo}</span><span class="diff-no"></span><span class="diff-sign">−</span><span class="diff-text">${escapeHtml(row.line)}</span></div>`
      );
      oldNo += 1;
    } else {
      out.push(
        `<div class="diff-row add"><span class="diff-no"></span><span class="diff-no">${newNo}</span><span class="diff-sign">+</span><span class="diff-text">${escapeHtml(row.line)}</span></div>`
      );
      newNo += 1;
    }
  }

  if (limited || diff.truncated) {
    out.push(
      '<div class="diff-row gap"><span class="diff-no"></span><span class="diff-no"></span><span class="diff-sign"></span><span class="diff-text">… 差异过大，其余部分未展示 …</span></div>'
    );
  }

  return {
    html: `<div class="diff">${out.join('')}</div>`,
    adds: diff.adds,
    dels: diff.dels,
  };
}
