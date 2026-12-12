// 紧凑型 Aho-Corasick 多模式匹配器：替代把 10 万级 token 拼成大正则的做法。
// 只返回命中的模式文本，不输出被扫描内容；空模式/超长模式由调用方过滤。

const ROOT = 0;
const CODE_UNITS = 65536;

export interface MultiMatchEntry {
  text: string;
  boundary?: boolean;
}

interface Pattern {
  text: string;
  boundary: boolean;
}

interface Matcher {
  match(
    text: string,
    onMatch: (pattern: string, start: number, end: number) => void,
  ): number | undefined;
}

interface Trie {
  patterns: Pattern[];
  parent: Uint32Array;
  edgeChar: Uint16Array;
  outHead: Int32Array;
  outNext: Int32Array;
  nodeCount: number;
  maxLength: number;
}

interface Edges {
  start: Uint32Array;
  next: Uint32Array;
}

interface FailureLinks {
  fail: Uint32Array;
  dict: Uint32Array;
}

interface MatchState {
  patterns: Pattern[];
  outHead: Int32Array;
  outNext: Int32Array;
  edgeChar: Uint16Array;
  start: Uint32Array;
  next: Uint32Array;
  fail: Uint32Array;
  dict: Uint32Array;
  rootNext: Int32Array;
  current: number;
}

function compareText(a: Pattern, b: Pattern): number {
  return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
}

function commonPrefix(a: string, b: string, max: number): number {
  let index = 0;
  while (index < max && a.charCodeAt(index) === b.charCodeAt(index)) index += 1;
  return index;
}

function isWordCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function boundaryOk(text: string, endIndex: number, length: number): boolean {
  const startIndex = endIndex - length + 1;
  if (startIndex > 0 && isWordCode(text.charCodeAt(startIndex - 1))) return false;
  const nextIndex = endIndex + 1;
  return nextIndex >= text.length || !isWordCode(text.charCodeAt(nextIndex));
}

function buildTrie(patterns: Pattern[]): Trie {
  let total = 0;
  let maxLength = 0;
  for (const pattern of patterns) {
    total += pattern.text.length;
    if (pattern.text.length > maxLength) maxLength = pattern.text.length;
  }
  const capacity = total + 1;
  const parent = new Uint32Array(capacity);
  const edgeChar = new Uint16Array(capacity);
  const outHead = new Int32Array(capacity).fill(-1);
  const outNext = new Int32Array(patterns.length).fill(-1);
  const path = new Uint32Array(maxLength + 1);
  let nodeCount = 0;
  let previous = '';
  for (let index = 0; index < patterns.length; index += 1) {
    const text = patterns[index].text;
    const shared = commonPrefix(previous, text, Math.min(previous.length, text.length));
    for (let depth = shared; depth < text.length; depth += 1) {
      nodeCount += 1;
      parent[nodeCount] = path[depth];
      edgeChar[nodeCount] = text.charCodeAt(depth);
      path[depth + 1] = nodeCount;
    }
    const terminal = path[text.length];
    outNext[index] = outHead[terminal];
    outHead[terminal] = index;
    previous = text;
  }
  return { patterns, parent, edgeChar, outHead, outNext, nodeCount, maxLength };
}

function buildEdges(trie: Trie): Edges {
  const { parent, nodeCount } = trie;
  const total = nodeCount + 1;
  const counts = new Uint32Array(total + 1);
  for (let node = 1; node <= nodeCount; node += 1) counts[parent[node]] += 1;
  const start = new Uint32Array(total + 1);
  let sum = 0;
  for (let node = 0; node < total; node += 1) {
    start[node] = sum;
    sum += counts[node];
  }
  start[total] = sum;
  const cursor = start.slice();
  const next = new Uint32Array(nodeCount);
  for (let node = 1; node <= nodeCount; node += 1) {
    const owner = parent[node];
    next[cursor[owner]] = node;
    cursor[owner] += 1;
  }
  return { start, next };
}

// 同一父节点的子边按 pattern 排序后的字符递增创建，可直接二分。
function findEdge(
  node: number,
  code: number,
  start: Uint32Array,
  next: Uint32Array,
  edgeChar: Uint16Array,
): number {
  let low = start[node];
  let high = start[node + 1] - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const child = next[mid];
    const childCode = edgeChar[child];
    if (childCode === code) return child;
    if (childCode < code) low = mid + 1;
    else high = mid - 1;
  }
  return ROOT;
}

function buildFailureLinks(trie: Trie, edges: Edges): FailureLinks {
  const { edgeChar, outHead, nodeCount } = trie;
  const { start, next } = edges;
  const total = nodeCount + 1;
  const fail = new Uint32Array(total);
  const dict = new Uint32Array(total);
  const queue = new Uint32Array(nodeCount);
  let head = 0;
  let tail = 0;
  for (let edge = start[ROOT]; edge < start[ROOT + 1]; edge += 1) {
    queue[tail] = next[edge];
    tail += 1;
  }
  while (head < tail) {
    const node = queue[head];
    head += 1;
    for (let edge = start[node]; edge < start[node + 1]; edge += 1) {
      const child = next[edge];
      const code = edgeChar[child];
      let candidate = fail[node];
      let target: number;
      for (;;) {
        target = findEdge(candidate, code, start, next, edgeChar);
        if (target !== ROOT || candidate === ROOT) break;
        candidate = fail[candidate];
      }
      fail[child] = target;
      dict[child] = outHead[target] !== -1 ? target : dict[target];
      queue[tail] = child;
      tail += 1;
    }
  }
  return { fail, dict };
}

function buildRootTable(trie: Trie, edges: Edges): Int32Array {
  const table = new Int32Array(CODE_UNITS);
  const { start, next } = edges;
  for (let edge = start[ROOT]; edge < start[ROOT + 1]; edge += 1) {
    const child = next[edge];
    table[trie.edgeChar[child]] = child;
  }
  return table;
}

function emitAt(
  state: MatchState,
  endIndex: number,
  text: string,
  onMatch: (pattern: string, start: number, end: number) => void,
): void {
  const { patterns, outHead, outNext, dict } = state;
  let node = state.current;
  while (node !== ROOT) {
    let index = outHead[node];
    while (index !== -1) {
      const pattern = patterns[index];
      if (!pattern.boundary || boundaryOk(text, endIndex, pattern.text.length)) {
        onMatch(pattern.text, endIndex - pattern.text.length + 1, endIndex + 1);
      }
      index = outNext[index];
    }
    node = dict[node];
  }
}

function stepFrom(state: MatchState, code: number): number {
  let node = state.current;
  for (;;) {
    if (node === ROOT) return state.rootNext[code];
    const target = findEdge(node, code, state.start, state.next, state.edgeChar);
    if (target !== ROOT) return target;
    node = state.fail[node];
  }
}

/**
 * boundary=true 时要求模式两侧不是 [A-Za-z0-9]（等价旧正则 lookaround）。
 * onMatch 额外返回命中区间 [start, end)（end 不含），供等值检查判断是否
 * 完整落在公开跨度内；只传文本的旧调用方不受影响。
 */
export function buildMultiMatcher(entries?: ReadonlyArray<MultiMatchEntry> | null): Matcher {
  const patterns: Pattern[] = [];
  for (const entry of entries || []) {
    const text = typeof entry === 'string' ? entry : entry?.text;
    if (typeof text !== 'string' || text.length === 0) continue;
    patterns.push({ text, boundary: Boolean(entry.boundary) });
  }
  patterns.sort(compareText);
  if (patterns.length === 0)
    return {
      match(): undefined {
        return undefined;
      },
    };
  const trie = buildTrie(patterns);
  const edges = buildEdges(trie);
  const links = buildFailureLinks(trie, edges);
  const state = {
    patterns,
    outHead: trie.outHead,
    outNext: trie.outNext,
    edgeChar: trie.edgeChar,
    start: edges.start,
    next: edges.next,
    fail: links.fail,
    dict: links.dict,
    rootNext: buildRootTable(trie, edges),
    current: ROOT,
  };
  return {
    match(text: string, onMatch: (pattern: string, start: number, end: number) => void): number {
      let hits = 0;
      const value = String(text ?? '');
      state.current = ROOT;
      for (let index = 0; index < value.length; index += 1) {
        state.current = stepFrom(state, value.charCodeAt(index));
        if (state.current === ROOT) continue;
        emitAt(state, index, value, (hit, start, end) => {
          hits += 1;
          onMatch(hit, start, end);
        });
      }
      return hits;
    },
  };
}
