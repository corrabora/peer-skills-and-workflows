// Content carries no reference a reader cannot resolve from a fresh clone.
//
// Machine-local paths are wrong in every file. In Markdown, any path that
// leads out of the repository is wrong, fenced or not, and a link outside a
// fence must also resolve to repository content. A path in prose names a
// location and need not exist yet; a link promises the reader can follow it.
// Code carries path-shaped data, so only the machine-local rules apply there.
// Link, image and reference-definition destinations are read as CommonMark
// through `markdown-reading.mjs`, the module that owns how the house lints
// read Markdown and number its lines.
import fs from 'node:fs';
import path from 'node:path';
import { findMachineLocalReferences, maskPublicUrls, pathTokens } from '../../../tools/lib/content-references.mjs';
import { lineOf, lineStarts, markdownParser } from './markdown-reading.mjs';
import { readOrRecord } from './source-read.mjs';

export const CROSS_REPO_PATH = 'cross-repo-path';
export const UNRESOLVABLE_LINK = 'unresolvable-link';

const MARKER = 'external-ref:';
// What this machine has done, not what the repository contains: a path into
// one resolves for the developer who produced it and for nobody else.
const MACHINE_STATE = new Set([
  '.git',
  '.peer-skills-and-workflows',
  'node_modules',
  'target',
  'dist',
  'dist-ssr',
  '.claude',
  '.vscode',
]);
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

/** True when `line` carries the marker followed by a rationale. */
function annotated(line) {
  const at = line?.indexOf(MARKER) ?? -1;
  if (at < 0) return false;
  const reason = line
    .slice(at + MARKER.length)
    .replace(/(?:-->|\*\/)\s*$/u, '')
    .trim();
  return reason.length > 0;
}

const within = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

function realpath(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

/** The repository-contained readings of `candidate` written in `file`: document directory first, then root. */
function readings(repoRoot, file, candidate) {
  const directory = path.dirname(file);
  return [path.resolve(repoRoot, directory, candidate), path.resolve(repoRoot, candidate)];
}

/**
 * True when `candidate` leads outside the repository however it is read:
 * absolute, lexically outside from both readings, or existing only through a
 * link whose canonical target lies outside the checkout. Existence alone is
 * not asked: a path may name a file that does not exist yet.
 */
function leavesRepository(repoRoot, realRoot, file, candidate) {
  if (path.isAbsolute(candidate)) return true;
  const inside = readings(repoRoot, file, candidate).filter((reading) => within(repoRoot, reading));
  if (inside.length === 0) return true;
  const existing = inside.map(realpath).filter(Boolean);
  return existing.length > 0 && existing.every((target) => !within(realRoot, target));
}

/** True when `candidate` names existing repository content that is not machine state. */
function resolvesWithin(repoRoot, realRoot, file, candidate) {
  return readings(repoRoot, file, candidate).some((reading) => {
    const target = realpath(reading);
    if (!target || !within(realRoot, target)) return false;
    return !path
      .relative(realRoot, target)
      .split(path.sep)
      .some((segment) => MACHINE_STATE.has(segment));
  });
}

// The tokens with which CommonMark opens a link's, an image's or a reference
// definition's destination; the syntax tree keeps the destination's text
// but not where it starts.
const DESTINATION_TOKENS = ['resourceDestination', 'definitionDestination'];
const LINKING_NODES = new Set(['link', 'image', 'definition']);

/**
 * The link, image and reference-definition destinations of Markdown `text`,
 * read as CommonMark: a map from one-based line number to `{ column,
 * destination }`, at the line and column where each destination starts.
 * Link syntax shown as code, or inside an HTML comment, is not a link. The
 * destination is the one CommonMark defines, with backslash escapes and
 * character references decoded and percent escapes kept as written.
 */
function linkDestinations(text) {
  const parse = markdownParser();
  const opened = [];
  const record = (token) => opened.push(token.start.offset);
  const enter = Object.fromEntries(DESTINATION_TOKENS.map((type) => [type, record]));
  const { tree, offset } = parse(text, { mdastExtensions: [{ enter }] });
  const starts = lineStarts(text);
  // The index of the last of the ascending `values` below `below`, or -1.
  const last = (values, below) => {
    let low = 0;
    let high = values.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[middle] < below) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  };
  const found = new Map();
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    pending.push(...(node.children ?? []));
    if (!LINKING_NODES.has(node.type) || typeof node.url !== 'string' || !node.position) continue;
    // A node's own destination is the last one opened inside it: a link's
    // text, which may hold an image, comes before its destination.
    const from = node.position.start.offset;
    const at = last(opened, node.position.end.offset);
    const start = offset + (at >= 0 && opened[at] >= from ? opened[at] : from);
    const line = lineOf(starts, start);
    if (!found.has(line + 1)) found.set(line + 1, []);
    found.get(line + 1).push({ column: start - starts[line], destination: node.url });
  }
  for (const entries of found.values()) entries.sort((a, b) => a.column - b.column);
  return found;
}

/**
 * Findings `{code, path, line, message}` for references in `text`, the
 * content of repository-relative `file`. `repoRoot` is the checkout the
 * references must resolve in. A line carrying `external-ref: <reason>`, or
 * following one, is exempt.
 */
export function externalRefFindings(text, file, { repoRoot }) {
  const realRoot = realpath(repoRoot) ?? repoRoot;
  const markdown = file.endsWith('.md');
  const lines = text.split(/\r?\n/u);
  const links = markdown ? linkDestinations(text) : new Map();
  const located = [];
  const add = (line, column, code, excerpt, reason) =>
    located.push({
      column,
      finding: {
        code,
        path: file,
        line,
        message: `${excerpt} (${reason}); point outside this repository with an https:// URL, or annotate the line with \`${MARKER} <reason>\``,
      },
    });

  lines.forEach((raw, index) => {
    const number = index + 1;
    if (annotated(raw) || annotated(lines[index - 1])) return;
    for (const finding of findMachineLocalReferences(raw)) {
      add(number, raw.indexOf(finding.excerpt), finding.code, finding.excerpt, finding.message);
    }
    if (!markdown) return;
    const line = maskPublicUrls(raw);
    const escaping = new Set();
    for (const match of pathTokens(line)) {
      const candidate = match[1];
      if (!leavesRepository(repoRoot, realRoot, file, candidate)) continue;
      escaping.add(candidate);
      add(
        number,
        match.index + match[0].indexOf(candidate),
        CROSS_REPO_PATH,
        candidate,
        'path that leads outside this repository',
      );
    }
    for (const { column, destination } of links.get(number) ?? []) {
      // A fragment names a place within the target, not a target.
      const candidate = destination.split('#')[0];
      if (!candidate || SCHEME.test(candidate)) continue;
      // A link that leaves the repository is one defect: report it once, whether the
      // path-token check above already saw it or only the link destination shows it.
      if (leavesRepository(repoRoot, realRoot, file, candidate)) {
        if (!escaping.has(candidate)) {
          escaping.add(candidate);
          add(number, column, CROSS_REPO_PATH, candidate, 'path that leads outside this repository');
        }
        continue;
      }
      if (resolvesWithin(repoRoot, realRoot, file, candidate)) continue;
      add(number, column, UNRESOLVABLE_LINK, candidate, 'link that resolves to nothing in this repository');
    }
  });

  return located.sort((a, b) => a.finding.line - b.finding.line || a.column - b.column).map(({ finding }) => finding);
}

// Text this lint reads: the source's prose and configuration types, the
// JavaScript this repository is written in, plain-text guidance, and the
// extensionless Git hook scripts. Binary and untyped files are outside it.
const SCANNED_EXTENSIONS = new Set(['md', 'json', 'yaml', 'yml', 'toml', 'txt', 'js', 'mjs', 'cjs', 'sh']);

const scanned = (file) => {
  const name = file.split('/').at(-1);
  if (file.startsWith('.githooks/') && !name.includes('.')) return true;
  return name.includes('.') && SCANNED_EXTENSIONS.has(name.split('.').at(-1));
};

/**
 * Run the lint over repository-relative `files`, reading each supported text
 * file through `read`; references must resolve inside `repoRoot`.
 */
export function collectExternalRefs({ files, read, repoRoot }) {
  const outcome = { lint: 'no-external-refs-lint', findings: [], notes: [], skipped: null, summary: '' };
  let candidates = 0;
  let count = 0;
  for (const original of files) {
    const file = original.replaceAll('\\', '/');
    if (!scanned(file)) continue;
    candidates += 1;
    const text = readOrRecord(read, original, outcome.findings, { path: file });
    if (text === undefined) continue;
    count += 1;
    outcome.findings.push(...externalRefFindings(text, file, { repoRoot }));
  }
  if (!candidates) {
    outcome.skipped = `no supported text file (${[...SCANNED_EXTENSIONS].map((ext) => `.${ext}`).join(', ')} or a Git hook script) was found`;
  }
  outcome.summary = `scanned ${count} file(s)`;
  return outcome;
}
