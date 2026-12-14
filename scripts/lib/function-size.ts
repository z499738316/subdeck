// 用 espree/TypeScript AST 计算函数物理行数，避免用正则误判多行模板/箭头函数。
import * as espree from 'espree';
import ts from 'typescript';

interface AstNode {
  type: string;
  loc?: { start: { line: number }; end: { line: number } };
  id?: AstNode;
  init?: AstNode;
  params?: AstNode[];
  body?: AstNode;
  value?: AstNode | string | number | boolean | null;
  key?: AstNode;
  name?: string;
}

interface FunctionSpan {
  name: string;
  startLine: number;
  endLine: number;
}

interface FunctionInfo extends FunctionSpan {
  key: string;
  length: number;
}

type ParseResult =
  | { ok: true; functions: FunctionInfo[]; error?: string }
  | { ok: false; functions?: FunctionInfo[]; error: string };

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

function isAstNode(value: unknown): value is AstNode {
  if (typeof value !== 'object' || value === null) return false;
  if (!('type' in value)) return false;
  return typeof value.type === 'string';
}

function keyName(key: AstNode | undefined): string {
  if (!key) return '';
  if (key.type === 'Identifier' || key.type === 'PrivateIdentifier') return key.name || '';
  if (key.type === 'Literal') return String(key.value ?? '');
  return '';
}

function isFunctionNode(node: AstNode): node is AstNode & { loc: NonNullable<AstNode['loc']> } {
  return Boolean(node && FUNCTION_TYPES.has(node.type));
}

function visitChildren(node: AstNode, visit: (node: AstNode) => void): void {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isAstNode(item)) visit(item);
    } else if (isAstNode(value)) {
      visit(value);
    }
  }
}

function visitFunctionBody(node: AstNode, visit: (node: AstNode) => void): void {
  for (const param of node.params || []) visit(param);
  if (node.body) visit(node.body);
}

function collectFunctions(ast: AstNode): FunctionSpan[] {
  const found: FunctionSpan[] = [];
  function visit(node: AstNode, inheritedName: string): void {
    if (isFunctionNode(node)) {
      found.push({
        name: node.id?.name || inheritedName || '(anonymous)',
        startLine: node.loc.start.line,
        endLine: node.loc.end.line,
      });
      visitFunctionBody(node, (child) => visit(child, ''));
      return;
    }
    if (node.type === 'VariableDeclarator' && node.init) {
      const name = node.id?.type === 'Identifier' ? node.id.name : '';
      visit(node.init, name || '');
      return;
    }
    if (
      (node.type === 'Property' ||
        node.type === 'MethodDefinition' ||
        node.type === 'PropertyDefinition') &&
      node.value &&
      isAstNode(node.value)
    ) {
      visit(node.value, keyName(node.key));
      return;
    }
    visitChildren(node, (child) => visit(child, ''));
  }
  visit(ast, '');
  return found;
}

// 同名函数按出现顺序编号，用于存量文件的“按名称与位置近似匹配”。
function withOrdinals(functions: FunctionSpan[]): FunctionInfo[] {
  const seen = new Map<string, number>();
  return functions.map((fn) => {
    const index = seen.get(fn.name) || 0;
    seen.set(fn.name, index + 1);
    return { ...fn, key: `${fn.name}#${index}`, length: fn.endLine - fn.startLine + 1 };
  });
}

export function parseFunctions(source: string, filePath: string): ParseResult {
  if (/\.(ts|tsx|mts|cts)$/.test(filePath)) {
    return parseTypeScriptFunctions(source, filePath);
  }
  let ast: unknown = null;
  let lastError: { message?: string } | null = null;
  const sourceTypes: Array<'module' | 'script'> = ['module', 'script'];
  for (const sourceType of sourceTypes) {
    try {
      ast = espree.parse(source, {
        ecmaVersion: 'latest',
        sourceType,
        loc: true,
        range: true,
      });
      lastError = null;
      break;
    } catch (e) {
      lastError = e instanceof Error ? e : { message: String(e) };
    }
  }
  if (!isAstNode(ast)) {
    return { ok: false, error: `${filePath}: ${lastError?.message || 'AST 解析失败'}` };
  }
  return { ok: true, functions: withOrdinals(collectFunctions(ast)) };
}

function parseTypeScriptFunctions(source: string, filePath: string): ParseResult {
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const found: FunctionSpan[] = [];

  const lineOf = (position: number): number =>
    sourceFile.getLineAndCharacterOfPosition(position).line + 1;
  const record = (name: string | undefined, node: ts.Node): void => {
    found.push({
      name: name || '(anonymous)',
      startLine: lineOf(node.getStart(sourceFile)),
      endLine: lineOf(node.end),
    });
  };

  function visit(node: ts.Node, inheritedName: string): void {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name && ts.isIdentifier(node.name) ? node.name.text : inheritedName;
      visit(node.initializer, name || '');
      return;
    }
    if (ts.isPropertyAssignment(node) && node.initializer) {
      visit(node.initializer, node.name?.getText(sourceFile) || inheritedName || '');
      return;
    }
    if (ts.isFunctionDeclaration(node)) {
      record(node.name?.text || inheritedName, node);
      ts.forEachChild(node, (child) => visit(child, ''));
      return;
    }
    if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) {
      record(node.name?.getText(sourceFile) || inheritedName, node);
      ts.forEachChild(node, (child) => visit(child, ''));
      return;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      record(inheritedName, node);
      ts.forEachChild(node, (child) => visit(child, ''));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, ''));
  }

  visit(sourceFile, '');
  return { ok: true, functions: withOrdinals(found) };
}

export function overlaps(
  ranges: Array<[number, number]>,
  startLine: number,
  endLine: number,
): boolean {
  return ranges.some(([start, end]) => start <= endLine && end >= startLine);
}

// 解析 `git diff -U0` 的新文件行区间（新增/修改行）。
export function parseAddedRanges(diffText: string | null | undefined): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const line of String(diffText || '').split('\n')) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count > 0) ranges.push([start, start + count - 1]);
  }
  return ranges;
}
