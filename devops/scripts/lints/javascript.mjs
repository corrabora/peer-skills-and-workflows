// Parsing for the house lints that read JavaScript structure.
//
// JavaScript runs through ESLint's public Linter API, which supplies its source
// and scope objects to the structural rules. TypeScript is parsed by the
// TypeScript compiler's own parser, which has no dependencies of its own.
import { loadToolchainPackage } from '../../../tools/lib/lint.mjs';

/** Code of the finding for a module the parser rejects. */
export const JAVASCRIPT_PARSE_ERROR = 'javascript-parse-error';
export const TYPESCRIPT_PARSE_ERROR = 'typescript-parse-error';

let linter;
let typescript;

function loadTypescript() {
  typescript ??= loadToolchainPackage('typescript');
  return typescript;
}

function eslintLinter() {
  if (linter) return linter;
  const { Linter } = loadToolchainPackage('eslint');
  linter = new Linter();
  return linter;
}

/**
 * Parse JavaScript `text` with the requested source type. Returns `{ sourceCode }` with ESLint's source
 * code object, or `{ error: { code, line, message } }` when the parser rejects the
 * text. A toolchain that cannot load throws rather than reading as a syntax
 * error.
 */
export function parseModule(text, { sourceType = 'module' } = {}) {
  const eslint = eslintLinter();
  const languageOptions = { ecmaVersion: 'latest', sourceType };
  const messages = eslint.verify(text, [{ files: ['**/*.js'], languageOptions }], { filename: 'input.js' });
  const fatal = messages.find((message) => message.fatal);
  if (fatal) {
    return { error: { code: JAVASCRIPT_PARSE_ERROR, line: fatal.line, message: fatal.message } };
  }
  return { sourceCode: eslint.getSourceCode() };
}

/**
 * Parse TypeScript module `text` with the TypeScript compiler. Returns `{ ts, sourceFile }`, the
 * compiler namespace and its source file, or `{ error: { code, line, message } }` at the first
 * syntax diagnostic. A toolchain that cannot load throws rather than reading as a syntax error.
 */
export function parseTypescript(text) {
  const ts = loadTypescript();
  const fileName = 'index.ts';
  const { diagnostics } = ts.transpileModule(text, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext },
  });
  const [first] = diagnostics;
  if (first) {
    const position = first.file?.getLineAndCharacterOfPosition(first.start ?? 0);
    return {
      error: {
        code: TYPESCRIPT_PARSE_ERROR,
        line: (position?.line ?? 0) + 1,
        message: ts.flattenDiagnosticMessageText(first.messageText, '\n'),
      },
    };
  }
  return { ts, sourceFile: ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS) };
}

/** The property name a member expression reads, when it is static; otherwise null. */
export function memberName(node) {
  if (node?.type !== 'MemberExpression') return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  return node.computed && node.property.type === 'Literal' ? String(node.property.value) : null;
}

/** Map each referencing identifier in `sourceCode` to the variable it resolves to, or null. */
export function resolvedReferences(sourceCode) {
  const references = new WeakMap();
  for (const scope of sourceCode.scopeManager.scopes) {
    for (const reference of scope.references) references.set(reference.identifier, reference.resolved);
  }
  return references;
}

/**
 * Whether `node` is the unshadowed global `name`, such as `require`, `module`
 * or `exports`: an identifier with that name that `references`, from
 * `resolvedReferences`, resolves to no declaration in the module.
 */
export function intrinsic(references, node, name) {
  return node?.type === 'Identifier' && node.name === name && !(references.get(node)?.defs.length > 0);
}

/** Whether `node` reads `module.exports` through the unshadowed global `module`. */
export function moduleExports(references, node) {
  return memberName(node) === 'exports' && intrinsic(references, node.object, 'module');
}
