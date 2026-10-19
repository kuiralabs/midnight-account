// The rules the SDK keeps (docs/sdk-surface.md), checked against its sources
// rather than trusted to review. Each module under src/ is parsed, so a
// string or a comment can neither hide a breach nor fake one: the SDK reads
// no environment and prints nothing (it touches `process` only for its id),
// reads the system clock only as the default clock, sets the network id only
// from the context, writes files only where an application named, and
// imports only its own modules, its compiled contract and its dependencies,
// never the application side of this repository or the test kit.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const CHAIN = fileURLToPath(new URL('../', import.meta.url));
const SDK = join(CHAIN, 'src');
const CONTRACT = join(CHAIN, 'managed');

const sourcesUnder = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sourcesUnder(join(directory, entry.name)) : entry.name.endsWith('.ts') ? [join(directory, entry.name)] : [],
  );

const modules = sourcesUnder(SDK).map((path) => ({ name: relative(SDK, path), path, source: ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true) }));

// Every node of a module.
const nodesOf = (node: ts.Node): ts.Node[] => [node, ...node.getChildren().flatMap(nodesOf)];

// The modules where some node satisfies `breaches`.
const where = (breaches: (node: ts.Node) => boolean): readonly string[] => modules.filter(({ source }) => nodesOf(source).some(breaches)).map(({ name }) => name).sort();

const isIdentifier = (node: ts.Node, name: string): boolean => ts.isIdentifier(node) && node.text === name;

// `process` used as anything but `process.pid`.
const usesProcess = (node: ts.Node): boolean =>
  isIdentifier(node, 'process') && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && node.parent.name.text === 'pid');

// The module specifiers of every import, re-export and dynamic import.
const specifiersOf = (source: ts.SourceFile): readonly string[] =>
  nodesOf(source).flatMap((node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) return [node.moduleSpecifier.text];
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return node.arguments.map((argument) => (ts.isStringLiteralLike(argument) ? argument.text : '<computed>'));
    return [];
  });

const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const PROCESS_MODULES = new Set(['process', 'node:process']);
// What can change the file system, whatever it is imported as.
const WRITES = /^(write|writeFile|writev|appendFile|rename|mkdir|mkdtemp|rm|rmdir|unlink|open|createWriteStream|copyFile|cp|truncate|ftruncate|symlink|link|chmod|fchmod|lchmod|chown|fchown|lchown|utimes|futimes|lutimes)(Sync)?$/;
const WRITERS = ['artefacts.ts', 'directoryStore.ts'];

const importsFrom = (source: ts.SourceFile, modulesNamed: ReadonlySet<string>): readonly ts.ImportDeclaration[] =>
  source.statements.filter((statement): statement is ts.ImportDeclaration => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && modulesNamed.has(statement.moduleSpecifier.text));

const importedNames = (declaration: ts.ImportDeclaration): readonly string[] => {
  const bindings = declaration.importClause?.namedBindings;
  if (bindings === undefined) return declaration.importClause?.name === undefined ? [] : ['default'];
  return ts.isNamespaceImport(bindings) ? ['*'] : bindings.elements.map((element) => (element.propertyName ?? element.name).text);
};

describe('the SDK', () => {
  it('has modules to check, its entry points among them', () => {
    assert.ok(modules.length > 20);
    assert.ok(modules.some(({ name }) => name.startsWith(`entry${'/'}`)));
  });

  it('reads no environment and prints nothing: it touches the process only for its id', () => {
    assert.deepEqual(where(usesProcess), []);
    assert.deepEqual(
      modules.filter(({ source }) => importsFrom(source, PROCESS_MODULES).length > 0).map(({ name }) => name),
      [],
    );
  });

  it('prints nothing, by any name', () => {
    assert.deepEqual(where((node) => isIdentifier(node, 'console') || isIdentifier(node, 'globalThis')), []);
  });

  it("reads the system clock only as the default clock, and in the stores' test suite, which checks a store stamps by it", () => {
    const readsClock = (node: ts.Node): boolean =>
      (ts.isNewExpression(node) && isIdentifier(node.expression, 'Date') && (node.arguments === undefined || node.arguments.length === 0)) ||
      (ts.isPropertyAccessExpression(node) && isIdentifier(node.expression, 'Date') && node.name.text === 'now') ||
      (ts.isElementAccessExpression(node) && isIdentifier(node.expression, 'Date'));
    assert.deepEqual(where(readsClock), ['context.ts', 'testing.ts']);
  });

  it('sets the network id midnight-js reads only when a context is built', () => {
    assert.deepEqual(where((node) => isIdentifier(node, 'setNetworkId')), ['context.ts']);
  });

  it('writes files only in the artefact cache and the directory store, under the directories an application names', () => {
    const writers = modules.filter(({ source }) => importsFrom(source, FS_MODULES).some((declaration) => importedNames(declaration).some((name) => name === '*' || name === 'default' || WRITES.test(name))));
    assert.deepEqual(writers.map(({ name }) => name).sort(), WRITERS);
  });

  it('imports only its own modules, its compiled contract and its dependencies', () => {
    const strays = modules.flatMap(({ name, path, source }) =>
      specifiersOf(source)
        .filter((specifier) => {
          if (specifier === '<computed>') return true;
          if (!specifier.startsWith('.')) return specifier.startsWith('@kuiralabs/midnight-account-chain') || specifier === '@midnight-ntwrk/testkit-js';
          const target = resolve(dirname(path), specifier);
          return !target.startsWith(`${SDK}/`) && !target.startsWith(`${CONTRACT}/`);
        })
        .map((specifier) => `${name}: ${specifier}`),
    );
    assert.deepEqual(strays, []);
  });
});
