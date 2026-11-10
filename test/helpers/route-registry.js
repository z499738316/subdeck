import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';

/*
 * 路由表静态解析：从 src/http/routes/index.js 的 createApiRoutes 返回数组出发，
 * 按 spread 顺序展开各域工厂的字面数组，输出与旧 server.js apiRoutes 相同的
 * { index, method, path, auth, handler } 形状（正则路径统一写成 `re:<pattern>`）。
 * 只读源码，不执行模块，避免 import 副作用。
 */

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseFile(file) {
  return espree.parse(fs.readFileSync(file, 'utf8'), {
    ecmaVersion: 'latest',
    sourceType: 'module',
  });
}

function resolveModuleTarget(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`无法解析路由模块 ${specifier}（来自 ${fromFile}）`);
}

function importMap(ast, fromFile) {
  const map = new Map();
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration') continue;
    const target = resolveModuleTarget(fromFile, node.source.value);
    for (const specifierNode of node.specifiers) {
      if (specifierNode.type !== 'ImportSpecifier') continue;
      map.set(specifierNode.local.name, target);
    }
  }
  return map;
}

function findFunctionDeclaration(ast, name) {
  for (const node of ast.body) {
    if (node.type === 'FunctionDeclaration' && node.id?.name === name) return node;
    if (
      node.type === 'ExportNamedDeclaration' &&
      node.declaration?.type === 'FunctionDeclaration' &&
      node.declaration.id?.name === name
    ) {
      return node.declaration;
    }
  }
  return null;
}

function returnArray(fn, name, file) {
  for (const statement of fn.body.body) {
    if (statement.type !== 'ReturnStatement') continue;
    if (statement.argument?.type === 'ArrayExpression') return statement.argument;
  }
  throw new Error(`${file} 的 ${name} 必须返回数组字面量`);
}

function propertyOf(element, key) {
  for (const property of element.properties) {
    if (property.type !== 'Property') continue;
    const name = property.key.name ?? property.key.value;
    if (name === key) return property.value;
  }
  return null;
}

function routeValue(node, key) {
  if (node.type === 'Literal') {
    if (key === 'path' && node.regex) return `re:${node.regex.pattern}`;
    return node.value;
  }
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed) {
    return `${node.object.name}.${node.property.name}`;
  }
  throw new Error(`路由字段 ${key} 使用了不支持的表达式 ${node.type}`);
}

function parseRouteElement(element, context = {}) {
  if (element.type === 'ObjectExpression') return routeObject(element);
  if (element.type === 'CallExpression' && element.callee.type === 'Identifier') {
    return routeCall(element, context);
  }
  throw new Error(`路由项必须是对象字面量或 authRoute 调用，实际为 ${element.type}`);
}

function routeObject(element) {
  return {
    method: routeValue(propertyOf(element, 'method'), 'method'),
    path: routeValue(propertyOf(element, 'path'), 'path'),
    auth: routeValue(propertyOf(element, 'auth'), 'auth'),
    handler: routeValue(propertyOf(element, 'handler'), 'handler'),
  };
}

function helperFunction(ast, name) {
  for (const raw of ast.body) {
    const node = raw.type === 'ExportNamedDeclaration' ? raw.declaration : raw;
    if (!node) continue;
    if (node.type === 'FunctionDeclaration' && node.id?.name === name) return node;
    if (node.type !== 'VariableDeclaration') continue;
    for (const declarator of node.declarations) {
      if (declarator.id?.name === name && declarator.init) return declarator.init;
    }
  }
  return null;
}

function helperObject(fn, name, file) {
  if (fn.type === 'ArrowFunctionExpression' && fn.body.type === 'ObjectExpression') {
    return fn.body;
  }
  if (!fn.body || fn.body.type !== 'BlockStatement') {
    throw new Error(`${file} 的 ${name} 必须直接返回对象字面量`);
  }
  for (const statement of fn.body.body) {
    if (statement.type === 'ReturnStatement' && statement.argument?.type === 'ObjectExpression') {
      return statement.argument;
    }
  }
  throw new Error(`${file} 的 ${name} 必须返回对象字面量`);
}

function bindingsFor(fn, call) {
  const bindings = new Map();
  fn.params.forEach((param, index) => {
    if (param.type === 'Identifier') {
      bindings.set(param.name, call.arguments[index] || null);
    } else if (param.type === 'AssignmentPattern' && param.left.type === 'Identifier') {
      bindings.set(param.left.name, call.arguments[index] || param.right);
    }
  });
  return bindings;
}

function boundNode(node, bindings) {
  if (node?.type === 'Identifier' && bindings.has(node.name)) return bindings.get(node.name);
  return node;
}

function routeCall(call, { file, ast, imports }) {
  const name = call.callee.name;
  const moduleFile = imports?.get(name) || file;
  const moduleAst = moduleFile === file ? ast : parseFile(moduleFile);
  const fn = helperFunction(moduleAst, name);
  if (!fn) throw new Error(`无法解析路由构造器 ${name}（${moduleFile}）`);
  const object = helperObject(fn, name, moduleFile);
  const bindings = bindingsFor(fn, call);
  const result = {};
  for (const property of object.properties) {
    if (property.type !== 'Property') continue;
    const key = property.key.name ?? property.key.value;
    const node = boundNode(property.value, bindings);
    if (!node) throw new Error(`路由构造器 ${name} 缺少参数 ${key}`);
    result[key] = routeValue(node, key);
  }
  return result;
}

function expandElement(element, routesFile, imports, routes) {
  if (element.type !== 'SpreadElement') {
    routes.push(
      parseRouteElement(element, { file: routesFile, ast: parseFile(routesFile), imports }),
    );
    return;
  }
  const call = element.argument;
  if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier') {
    throw new Error('createApiRoutes 只能展开域工厂调用');
  }
  const factory = call.callee.name;
  const moduleFile = imports.get(factory);
  if (!moduleFile) throw new Error(`createApiRoutes 未导入域工厂 ${factory}`);
  const ast = parseFile(moduleFile);
  const fn = findFunctionDeclaration(ast, factory);
  if (!fn) throw new Error(`${moduleFile} 缺少 ${factory}`);
  const array = returnArray(fn, factory, moduleFile);
  const factoryImports = importMap(ast, moduleFile);
  for (const moduleElement of array.elements) {
    routes.push(
      parseRouteElement(moduleElement, { file: moduleFile, ast, imports: factoryImports }),
    );
  }
}

export function parseApiRoutes(root = defaultRoot) {
  const routesFile = path.join(root, 'src/http/routes/index.js');
  const ast = parseFile(routesFile);
  const imports = importMap(ast, routesFile);
  const fn = findFunctionDeclaration(ast, 'createApiRoutes');
  if (!fn) throw new Error(`${routesFile} 缺少 createApiRoutes`);
  const array = returnArray(fn, 'createApiRoutes', routesFile);
  const routes = [];
  for (const element of array.elements) expandElement(element, routesFile, imports, routes);
  return routes.map((route, index) => ({ index, ...route }));
}
