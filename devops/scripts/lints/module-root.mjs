// Detection for JavaScript and TypeScript declaration/re-export roots.
//
// A module root declares what a module contains and exposes; it does not
// implement it. Imports and re-exports belong there; every other top-level
// statement is an implementation that belongs in a topical sibling module.
import {
  intrinsic,
  memberName,
  moduleExports,
  parseModule,
  parseTypescript,
  resolvedReferences,
} from './javascript.mjs';
import { directoryOf, inTestTree, moduleType, readPackageManifests } from './javascript-files.mjs';
import { applyFileAllowance, fileAllowance } from './allowances.mjs';
import { readOrRecord } from './source-read.mjs';

export const MODULE_ROOT_DEFINITION = 'module-root-definition';

function bindingPattern(node) {
  if (node.type === 'Identifier') return true;
  if (node.type === 'RestElement') return bindingPattern(node.argument);
  if (node.type === 'ArrayPattern') return node.elements.every((part) => part === null || bindingPattern(part));
  return (
    node.type === 'ObjectPattern' &&
    node.properties.every((part) =>
      part.type === 'RestElement' ? bindingPattern(part) : !part.computed && bindingPattern(part.value),
    )
  );
}

function declarationSurface(sourceCode, commonjs) {
  const references = resolvedReferences(sourceCode);
  const requiresModule = (node) =>
    commonjs &&
    node?.type === 'CallExpression' &&
    intrinsic(references, node.callee, 'require') &&
    node.arguments.length === 1 &&
    node.arguments[0].type === 'Literal' &&
    typeof node.arguments[0].value === 'string';

  const required = new Set();
  for (const statement of sourceCode.ast.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declaration of statement.declarations) {
      if (!bindingPattern(declaration.id) || !requiresModule(declaration.init)) continue;
      for (const variable of sourceCode.getDeclaredVariables(declaration)) required.add(variable);
    }
  }
  const imported = (node) => {
    if (node?.type !== 'Identifier') return false;
    const variable = references.get(node);
    return required.has(variable) || variable?.defs.some((definition) => definition.type === 'ImportBinding');
  };
  const delegatedValue = (node) =>
    imported(node) ||
    requiresModule(node) ||
    (node.type === 'ObjectExpression' &&
      node.properties.every(
        (property) =>
          property.type === 'Property' &&
          property.kind === 'init' &&
          !property.method &&
          !property.computed &&
          (imported(property.value) || requiresModule(property.value)),
      ));
  const exportTarget = (node) =>
    moduleExports(references, node) ||
    (memberName(node) !== null &&
      (intrinsic(references, node.object, 'exports') || moduleExports(references, node.object)));

  return (statement) => {
    if (statement.type === 'ImportDeclaration' || statement.type === 'ExportAllDeclaration') return true;
    if (statement.type === 'ExportNamedDeclaration') {
      return (
        statement.declaration === null &&
        (statement.source !== null || statement.specifiers.every((specifier) => imported(specifier.local)))
      );
    }
    if (statement.type === 'ExportDefaultDeclaration') return imported(statement.declaration);
    if (statement.type === 'VariableDeclaration') {
      return statement.declarations.every(
        (declaration) => bindingPattern(declaration.id) && requiresModule(declaration.init),
      );
    }
    if (statement.type !== 'ExpressionStatement') return false;
    if (typeof statement.directive === 'string') return true;
    const expression = statement.expression;
    return (
      commonjs &&
      expression.type === 'AssignmentExpression' &&
      expression.operator === '=' &&
      exportTarget(expression.left) &&
      delegatedValue(expression.right)
    );
  };
}

function definitionDescription(statement) {
  const declaration = statement.declaration ?? statement;
  if (declaration.type === 'FunctionDeclaration') return `function \`${declaration.id?.name ?? '<anonymous>'}\``;
  if (declaration.type === 'ClassDeclaration') return `class \`${declaration.id?.name ?? '<anonymous>'}\``;
  if (declaration.type === 'VariableDeclaration') {
    return declaration.declarations.map(({ id }) => `variable \`${id.name ?? '<binding pattern>'}\``).join(', ');
  }
  return declaration.type;
}

const DEFINITION_MESSAGE = 'implements behavior in a module root; move it to a topical sibling module';

/**
 * Classify the top-level statements of a TypeScript root. Imports, re-exports,
 * type-only imports and re-exports, `import x = require('m')` with or without
 * `export`, `export =` and `export default` of an imported binding, and
 * directives declare the surface; everything else is a definition. A `.ts` root
 * is always a module, so CommonJS assignments are definitions here.
 */
function typescriptDeclarationSurface(ts, sourceFile) {
  const imported = new Set();
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name) imported.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) imported.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) imported.add(element.name.text);
    } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) {
      imported.add(statement.name.text);
    }
  }
  const importedIdentifier = (node) => ts.isIdentifier(node) && imported.has(node.text);
  // Parentheses introduce no definition: `export default (a)` exports `a`.
  // Only grouping is removed; an assertion or any other expression stays.
  const unparenthesized = (node) => (ts.isParenthesizedExpression(node) ? unparenthesized(node.expression) : node);
  const directive = (statement, index) =>
    sourceFile.statements
      .slice(0, index + 1)
      .every((prologue) => ts.isExpressionStatement(prologue) && ts.isStringLiteral(prologue.expression));

  return (statement, index) => {
    if (ts.isImportDeclaration(statement)) return true;
    if (ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier) return true;
      const clause = statement.exportClause;
      return (
        clause !== undefined &&
        ts.isNamedExports(clause) &&
        clause.elements.every((element) => importedIdentifier(element.propertyName ?? element.name))
      );
    }
    if (ts.isImportEqualsDeclaration(statement)) return ts.isExternalModuleReference(statement.moduleReference);
    if (ts.isExportAssignment(statement)) return importedIdentifier(unparenthesized(statement.expression));
    return ts.isExpressionStatement(statement) && directive(statement, index);
  };
}

function typescriptDefinitionDescription(ts, statement) {
  const named = (node) => (node?.name && ts.isIdentifier(node.name) ? node.name.text : null);
  if (ts.isFunctionDeclaration(statement)) return `function \`${named(statement) ?? '<anonymous>'}\``;
  if (ts.isClassDeclaration(statement)) return `class \`${named(statement) ?? '<anonymous>'}\``;
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations
      .map((declaration) => `variable \`${named(declaration) ?? '<binding pattern>'}\``)
      .join(', ');
  }
  if (ts.isInterfaceDeclaration(statement)) return `interface \`${statement.name.text}\``;
  if (ts.isTypeAliasDeclaration(statement)) return `type alias \`${statement.name.text}\``;
  if (ts.isEnumDeclaration(statement)) return `enum \`${statement.name.text}\``;
  if (ts.isModuleDeclaration(statement)) {
    if (statement.flags & ts.NodeFlags.GlobalAugmentation) return 'global augmentation';
    if (ts.isStringLiteral(statement.name)) return `module \`${statement.name.text}\``;
    const parts = [statement.name.text];
    for (let body = statement.body; body && ts.isModuleDeclaration(body); body = body.body) parts.push(body.name.text);
    return `namespace \`${parts.join('.')}\``;
  }
  if (ts.isImportEqualsDeclaration(statement)) return `import alias \`${statement.name.text}\``;
  if (ts.isExportAssignment(statement)) return statement.isExportEquals ? 'export assignment' : 'default export';
  return ts.SyntaxKind[statement.kind];
}

function typescriptRootFindings(text, path) {
  const { ts, sourceFile, error } = parseTypescript(text);
  if (error) return [{ code: error.code, path, line: error.line, message: error.message }];
  const declares = typescriptDeclarationSurface(ts, sourceFile);
  return sourceFile.statements
    .filter((statement, index) => !declares(statement, index))
    .map((statement) => ({
      code: MODULE_ROOT_DEFINITION,
      path,
      line: sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1,
      message: `${typescriptDefinitionDescription(ts, statement)} ${DEFINITION_MESSAGE}`,
    }));
}

/** Findings `{code, path, line, message}` for the module root at `path` with source `text`. */
export function moduleRootFindings(text, path, { sourceType = path.endsWith('.cjs') ? 'commonjs' : 'module' } = {}) {
  if (path.endsWith('.ts')) return typescriptRootFindings(text, path);
  const { sourceCode, error } = parseModule(text, { sourceType });
  if (error) {
    return [
      {
        code: error.code,
        path,
        line: error.line,
        message: error.message,
      },
    ];
  }
  const declares = declarationSurface(sourceCode, sourceType === 'commonjs');
  return sourceCode.ast.body
    .filter((statement) => !declares(statement))
    .map((statement) => ({
      code: MODULE_ROOT_DEFINITION,
      path,
      line: statement.loc.start.line,
      message: `${definitionDescription(statement)} ${DEFINITION_MESSAGE}`,
    }));
}

// A module root is named for its role, as `lib.rs` and `mod.rs` are in Rust.
const ROOT = /(?:^|\/)index\.(?:[cm]?js|ts)$/u;

/** The nearest `package.json` among `present` above a file, or null when none exists. */
const nearestManifest = (present) => (file) => {
  for (let directory = directoryOf(file); ; directory = directoryOf(directory)) {
    const manifest = directory ? `${directory}/package.json` : 'package.json';
    if (present.has(manifest)) return manifest;
    if (directory === '') return null;
  }
};

/**
 * Run the lint over repository-relative `files`, reading each through `read`.
 * A module root is an `index` module outside a test tree. A `.js` root is
 * parsed in the mode its nearest package manifest declares.
 */
export function collectModuleRoots({ files, read }) {
  const outcome = { lint: 'module-root-lint', findings: [], notes: [], skipped: null, summary: '' };
  const present = new Set(files.map((file) => file.replaceAll('\\', '/')));
  const originals = new Map(files.map((file) => [file.replaceAll('\\', '/'), file]));
  const readText = (file) => readOrRecord(read, originals.get(file) ?? file, outcome.findings, { path: file }) ?? null;

  const roots = new Set();
  for (const file of [...present].sort()) {
    if (!ROOT.test(file)) continue;
    if (inTestTree(file)) {
      outcome.notes.push(`${file}: test tree not examined`);
      continue;
    }
    roots.add(file);
  }

  outcome.summary = `${roots.size} module root(s) examined`;
  if (!roots.size) {
    outcome.skipped = 'no index modules exist outside test trees';
    return outcome;
  }

  // Only an `index.js` takes its module type from package metadata, and only
  // from its nearest package manifest; no other manifest is read.
  const manifests = new Set([...roots].filter((file) => file.endsWith('.js')).map(nearestManifest(present)));
  manifests.delete(null);
  const packages = readPackageManifests(manifests, readText, outcome);
  const unreadable = [...packages.values()].filter((entry) => entry === null).length;
  if (unreadable) {
    outcome.notes.push(
      `source analysis is incomplete: ${unreadable} package manifest(s) could not be read to give .js roots their module type`,
    );
  }

  for (const file of roots) {
    const sourceType = file.endsWith('.ts') ? 'module' : moduleType(file, packages);
    if (sourceType === null) {
      outcome.notes.push(`${file}: not examined; its nearest package manifest could not be read`);
      continue;
    }
    const text = readText(file);
    if (text === null) continue;
    if (applyFileAllowance(fileAllowance(text, outcome.lint), file, outcome)) continue;
    outcome.findings.push(...moduleRootFindings(text, file, { sourceType }));
  }
  return outcome;
}
