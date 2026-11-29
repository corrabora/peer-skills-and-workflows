// Cohesion checks for the public concepts defined by a JavaScript module.
//
// A holding pen is a module that accumulated unrelated behavior. Judging a
// real shared invariant is review's job; this settles the mechanical part. The
// module's exported bindings are its concepts. Two concepts are bound when the
// source binds them: one's definition mentions the other, any other top-level
// statement mentions both, or their names share a leading stem of at least
// four characters, found by the word-boundary heuristic `sharesStem`
// describes; a shared stem is naming evidence only, and review still judges
// whether the concepts belong together. Statements that only assemble exports
// bind nothing, because listing names together says nothing about how they
// relate. The number of connected components is a floor on the unrelated
// concerns held.
import path from 'node:path';
import { intrinsic, memberName, moduleExports, parseModule, resolvedReferences } from './javascript.mjs';
import { inTestTree, JAVASCRIPT, moduleType, readPackageManifests } from './javascript-files.mjs';
import { applyFileAllowance, fileAllowance } from './allowances.mjs';
import { readOrRecord } from './source-read.mjs';

export const HOLDING_PEN_CONCERNS = 'holding-pen-concerns';
export const HOLDING_PEN_CONTAINER = 'holding-pen-container';

/** File stems that name a category rather than a concept. */
const DEFAULT_CONTAINER_STEMS = Object.freeze([
  'base',
  'common',
  'core',
  'data',
  'definitions',
  'entities',
  'general',
  'helper',
  'helpers',
  'identifiers',
  'integration',
  'internal',
  'misc',
  'miscellaneous',
  'models',
  'objects',
  'shared',
  'stuff',
  'support',
  'things',
  'types',
  'util',
  'utils',
  'utility',
  'utilities',
  'various',
]);

const DEFAULT_MAX_CONCERNS = 4;
// A generic name is weak evidence, so it is reported only with more than this
// many unrelated concerns: two bound concepts under a generic name is a naming nit.
const CONTAINER_MIN_CONCERNS = 2;
// Shorter stems are too generic to trust: `Id` would bind `IdKind` to `Idle`.
const MIN_STEM_LENGTH = 4;

/**
 * True when two names share a leading stem of at least MIN_STEM_LENGTH
 * characters. When one name contains the other, the shorter name is the stem,
 * measured as written (`Request` / `RequestBuilder`, `MAX_` / `MAX_SIZE`).
 * Otherwise the whole common prefix is the stem when it ends at a word
 * boundary in each name: the prefix ends in an underscore, or the name
 * continues with an underscore or a digit, or with an uppercase letter after a
 * lowercase letter or digit. Only this whole-prefix test ignores trailing
 * underscores in its length, so `RequestBuilder` / `RequestError` share
 * `Request` and `PATH_TOKEN` / `PATH_LIMIT` share `PATH`, while `MAX_SIZE` /
 * `MAX_COUNT` share nothing. Failing that, the prefix is trimmed back to just
 * before its last capital and must still reach the minimum
 * (`GrantPermissionRequest` / `GrantPermissionResponse` share
 * `GrantPermission`), so `Request` and `Response` share no spurious `Re`. Inside
 * an all-caps word the trim drops only the final common letter: exactly `READ`
 * (`READABLE` / `READONLY`) trims to `REA` and binds nothing, while the longer
 * `CONTE` (`CONTENT_TYPE` / `CONTEXT_ROOT`) trims to `CONT` and binds. This is
 * a naming heuristic, not a judgment of cohesion.
 */
function sharesStem(left, right) {
  let common = 0;
  while (common < left.length && common < right.length && left[common] === right[common]) common++;
  if (common === 0) return false;
  if (common === left.length || common === right.length) return common >= MIN_STEM_LENGTH;
  const prefix = left.slice(0, common);
  const atBoundary = (name) =>
    /[_\p{Nd}]/u.test(name[common]) ||
    (/[\p{Ll}\p{Nd}]/u.test(prefix[common - 1]) && /\p{Lu}/u.test(name[common])) ||
    prefix.endsWith('_');
  if (atBoundary(left) && atBoundary(right) && prefix.replace(/_+$/u, '').length >= MIN_STEM_LENGTH) return true;
  let stem = 0;
  for (let index = prefix.length - 1; index > 0; index--) {
    if (/\p{Lu}/u.test(prefix[index])) {
      stem = index;
      break;
    }
  }
  return stem >= MIN_STEM_LENGTH;
}

/** The exported concepts of a module and the statements that only assemble exports. */
function exportedConcepts(sourceCode, commonjs) {
  const references = resolvedReferences(sourceCode);
  const concepts = new Map(); // key -> name; key is a variable or a CommonJS export name
  const assembly = new Set();
  // A binding imported or required from elsewhere is that module's concept,
  // passed through; only what this module defines can make it a pen.
  const defined = (variable) =>
    variable?.defs.length > 0 &&
    variable.defs.every(
      (definition) =>
        definition.type !== 'ImportBinding' &&
        !(
          definition.type === 'Variable' &&
          definition.node.init?.type === 'CallExpression' &&
          intrinsic(references, definition.node.init.callee, 'require')
        ),
    );
  const addVariable = (variable) => {
    if (defined(variable)) concepts.set(variable, variable.name);
  };
  const exportName = (node) =>
    memberName(node) !== null &&
    (intrinsic(references, node.object, 'exports') || moduleExports(references, node.object))
      ? memberName(node)
      : null;

  for (const statement of sourceCode.ast.body) {
    if (statement.type === 'ExportNamedDeclaration' && statement.declaration) {
      for (const variable of sourceCode.getDeclaredVariables(statement.declaration)) addVariable(variable);
    } else if (statement.type === 'ExportNamedDeclaration' && !statement.source) {
      assembly.add(statement);
      for (const specifier of statement.specifiers) addVariable(references.get(specifier.local));
    } else if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration;
      if (declaration.type === 'Identifier') {
        assembly.add(statement);
        addVariable(references.get(declaration));
      } else {
        const declared = sourceCode.getDeclaredVariables(declaration);
        if (declared.length) declared.forEach(addVariable);
        else concepts.set(statement, 'default');
      }
    } else if (commonjs && statement.type === 'ExpressionStatement') {
      const expression = statement.expression;
      if (expression.type !== 'AssignmentExpression' || expression.operator !== '=') continue;
      const { left, right } = expression;
      if (moduleExports(references, left) && right.type === 'ObjectExpression') {
        const listed = right.properties.every(
          (property) => property.type === 'Property' && !property.computed && property.value.type === 'Identifier',
        );
        if (listed) {
          assembly.add(statement);
          right.properties.forEach((property) => addVariable(references.get(property.value)));
          continue;
        }
      }
      if (moduleExports(references, left) && right.type === 'Identifier') {
        assembly.add(statement);
        addVariable(references.get(right));
        continue;
      }
      const name = exportName(left);
      if (name === null) continue;
      if (right.type === 'Identifier') {
        assembly.add(statement);
        addVariable(references.get(right));
      } else {
        concepts.set(statement, name);
      }
    }
  }
  return { concepts, assembly };
}

/** Connected components over the module's exported concepts, as representative names. */
function concernComponents(sourceCode, commonjs) {
  const { concepts, assembly } = exportedConcepts(sourceCode, commonjs);
  const keys = [...concepts.keys()];
  if (keys.length < 2) return null;
  const parent = new Map(keys.map((key) => [key, key]));
  const find = (key) => {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  };
  const join = (a, b) => parent.set(find(b), find(a));

  // Each top-level statement, other than pure export assembly, binds every
  // concept it declares or mentions. Mentions are resolved through scope, so a
  // parameter that shadows a concept's name binds nothing.
  const statements = sourceCode.ast.body.filter((statement) => !assembly.has(statement));
  const mentioned = new Map(statements.map((statement) => [statement, new Set()]));
  const owner = (node) => statements.find((s) => s.range[0] <= node.range[0] && node.range[1] <= s.range[1]);
  for (const statement of statements) {
    if (concepts.has(statement)) mentioned.get(statement).add(statement);
    const declaration = statement.declaration ?? statement;
    for (const variable of sourceCode.getDeclaredVariables(declaration)) {
      if (concepts.has(variable)) mentioned.get(statement).add(variable);
    }
  }
  for (const scope of sourceCode.scopeManager.scopes) {
    for (const reference of scope.references) {
      if (!concepts.has(reference.resolved)) continue;
      const statement = owner(reference.identifier);
      if (statement) mentioned.get(statement).add(reference.resolved);
    }
  }
  for (const set of mentioned.values()) {
    const [first, ...rest] = set;
    for (const other of rest) join(first, other);
  }
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      if (sharesStem(concepts.get(keys[i]), concepts.get(keys[j]))) join(keys[i], keys[j]);
    }
  }
  const representatives = new Map();
  for (const key of keys) if (!representatives.has(find(key))) representatives.set(find(key), concepts.get(key));
  return [...representatives.values()];
}

function summary(names) {
  const shown = names.slice(0, 6).join(', ');
  return names.length > 6 ? `${shown}, …` : shown;
}

/**
 * Findings `{code, path, line, message}` for disconnected exported concepts or
 * corroborated container naming in the module at `file` with source `text`.
 */
export function holdingPenFindings(
  text,
  file,
  {
    maxConcerns = DEFAULT_MAX_CONCERNS,
    containerStems = [],
    sourceType = file.endsWith('.cjs') ? 'commonjs' : 'module',
  } = {},
) {
  const { sourceCode, error } = parseModule(text, { sourceType });
  if (error) return [{ code: error.code, path: file, line: error.line, message: error.message }];
  const components = concernComponents(sourceCode, sourceType === 'commonjs');
  if (!components) return [];
  const stem = path.posix.basename(file).replace(/\.[cm]?js$/u, '');
  const container = DEFAULT_CONTAINER_STEMS.includes(stem) || containerStems.includes(stem);
  if (container && components.length > CONTAINER_MIN_CONCERNS) {
    return [
      {
        code: HOLDING_PEN_CONTAINER,
        path: file,
        line: 1,
        message:
          `\`${stem}\` names a category rather than a concept, and the module holds ${components.length} ` +
          `unrelated concerns: ${summary(components)}; name each module for the one thing it owns`,
      },
    ];
  }
  if (components.length > maxConcerns) {
    return [
      {
        code: HOLDING_PEN_CONCERNS,
        path: file,
        line: 1,
        message:
          `the module holds ${components.length} concerns with no source-level link between them: ` +
          `${summary(components)}; split it so each module owns one`,
      },
    ];
  }
  return [];
}

/** Run the lint over repository-relative `files`, reading each through `read`. */
export function collectHoldingPens({ files, read, ...options }) {
  const outcome = { lint: 'holding-pen-lint', findings: [], notes: [], skipped: null, summary: '' };
  const originals = new Map(files.map((file) => [file.replaceAll('\\', '/'), file]));
  const selected = [...originals.keys()].filter(
    (file) => JAVASCRIPT.test(file) && !inTestTree(file) && !/\.test\.[cm]?js$/u.test(file),
  );
  if (!selected.length) {
    outcome.skipped = 'no authored JavaScript exists outside test trees and .test files';
    return outcome;
  }
  const readText = (file) => readOrRecord(read, originals.get(file) ?? file, outcome.findings, { path: file }) ?? null;
  const packages = readPackageManifests(originals.keys(), readText, outcome);
  if ([...packages.values()].some((manifest) => manifest === null)) {
    outcome.notes.push('source analysis is incomplete: one or more package manifests could not be read');
  }
  let examined = 0;
  for (const file of selected) {
    const sourceType = moduleType(file, packages);
    if (sourceType === null) {
      outcome.notes.push(`${file}: not examined; its nearest package manifest could not be read`);
      continue;
    }
    const text = readText(file);
    if (text === null) continue;
    if (applyFileAllowance(fileAllowance(text, outcome.lint), file, outcome)) continue;
    examined += 1;
    outcome.findings.push(...holdingPenFindings(text, file, { ...options, sourceType }));
  }
  outcome.summary = `${examined} file(s) examined`;
  return outcome;
}
