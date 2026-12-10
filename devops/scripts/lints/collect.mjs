// The shared boundary between a lint's repository metadata and its collector.
//
// For each lint it reads devops/scripts/<lint>.json and <lint>-allowlist.json
// (an absent file means defaults), validates both, and stops before any
// content read when either has a defect, reporting all of them. Declared
// submodules and excluded trees are removed before the collector reads
// anything. Exception rows apply only to the lint's own rule codes, and stale
// rows and exclusions are judged only after a complete run of an applicable lint.
import { MACHINE_LOCAL_CODES } from '../../../tools/lib/content-references.mjs';
import { applyAllowlist, readAllowlist } from './allowances.mjs';
import { FILE_READ_ERROR, readOrRecord } from './source-read.mjs';
import { readLintConfig } from './config.mjs';
import { applyExclusions } from './exclusions.mjs';
import { HOLDING_PEN_CONCERNS, HOLDING_PEN_CONTAINER, collectHoldingPens } from './holding-pen.mjs';
import { JAVASCRIPT_PARSE_ERROR, TYPESCRIPT_PARSE_ERROR } from './javascript.mjs';
import { MANIFEST_PARSE_ERROR } from './javascript-files.mjs';
import { MODULE_ROOT_DEFINITION, collectModuleRoots } from './module-root.mjs';
import { CROSS_REPO_PATH, UNRESOLVABLE_LINK, collectExternalRefs } from './no-external-refs.mjs';
import { PHASE_REFERENCE, PLAN_REFERENCE, collectPlanRefs } from './no-plan-refs.mjs';
import { TRANSCRIPT_REFERENCE, collectTranscriptRefs } from './no-transcript-refs.mjs';
import { collectFindingRefs } from './no-finding-refs.mjs';
import { LINT_NAMES } from './names.mjs';

/** An allowlist row for a lint whose rule accepts no exception. */
export const ALLOWLIST_NOT_PERMITTED = 'allowlist-not-permitted';

// Findings that mean the analysis itself did not complete; no exception may hide them.
const INCOMPLETE = new Set([FILE_READ_ERROR, JAVASCRIPT_PARSE_ERROR, TYPESCRIPT_PARSE_ERROR, MANIFEST_PARSE_ERROR]);

// A lint's facts live in four places: its name in `names.mjs`, which the
// registry reads without loading any lint; here, under that name, its allowed
// finding codes and its collector; `SETTINGS` and `FIXED_EXCLUSIONS` in
// `config.mjs`, the settings its configuration accepts and any fixed exclusion
// list; and `LOADS_TOOLCHAIN` in `lint.mjs`, whether it loads the authoring
// toolchain. The table is read-only: each definition and its allowed codes are
// frozen where they are made, so no importer can change what a lint allows or
// how it collects.
const lintDefinition = (allowCodes, collect) => Object.freeze({ allowCodes: Object.freeze(allowCodes), collect });

export const LINTS = Object.freeze({
  'module-root-lint': lintDefinition([MODULE_ROOT_DEFINITION], ({ files, read }) =>
    collectModuleRoots({ files, read }),
  ),
  'holding-pen-lint': lintDefinition([HOLDING_PEN_CONCERNS, HOLDING_PEN_CONTAINER], ({ files, read, config }) =>
    collectHoldingPens({ files, read, maxConcerns: config.maxConcerns, containerStems: config.containerStems }),
  ),
  'no-plan-refs-lint': lintDefinition([PLAN_REFERENCE, PHASE_REFERENCE], ({ files, read, config }) =>
    collectPlanRefs({ files, read, planWords: config.planWords, planRoots: config.planRoots }),
  ),
  'no-external-refs-lint': lintDefinition(
    [...MACHINE_LOCAL_CODES, CROSS_REPO_PATH, UNRESOLVABLE_LINK],
    ({ files, read, repoRoot }) => collectExternalRefs({ files, read, repoRoot }),
  ),
  'no-transcript-refs-lint': lintDefinition(
    [TRANSCRIPT_REFERENCE],
    ({ files, read, config, configPath, allowlistPath }) =>
      collectTranscriptRefs({ files, read, transcripts: config.transcripts ?? [], configPath, allowlistPath }),
  ),
  // Finding numbers are never acceptable in authored content, so no allowlist
  // row can waive this lint's rule; FINDING_REFERENCE stays out of allowCodes.
  'no-finding-refs-lint': lintDefinition([], ({ files, read }) => collectFindingRefs({ files, read })),
});

/** The lints this loader can run, in registry order (defined in `names.mjs`). */
export { LINT_NAMES };

/** Repository paths of a lint's settings and exception files. */
export const metadataPaths = (lint) => ({
  configPath: `devops/scripts/${lint}.json`,
  allowlistPath: `devops/scripts/${lint}-allowlist.json`,
});

/**
 * Collect one repository lint over repository-relative `files`, reading
 * through `read` (which throws an ENOENT error for an absent file); `submodules`
 * names trees owned by another repository.
 */
export function collectLint(lint, { files, read, repoRoot, submodules = [] }) {
  const outcome = { lint, findings: [], notes: [], skipped: null, summary: '' };
  const { configPath, allowlistPath } = metadataPaths(lint);
  const definition = Object.hasOwn(LINTS, lint) ? LINTS[lint] : null;
  if (!definition) {
    outcome.findings.push(...readLintConfig(lint, null, configPath).findings);
    return outcome;
  }

  const metadata = (file) => readOrRecord(read, file, outcome.findings, { reader: 'the reader', absent: null });
  const configText = metadata(configPath);
  const allowlistText = metadata(allowlistPath);
  const settings = configText === undefined ? null : readLintConfig(lint, configText, configPath);
  const exceptions = allowlistText === undefined ? null : readAllowlist(allowlistText, allowlistPath);
  outcome.findings.push(...(settings?.findings ?? []), ...(exceptions?.findings ?? []));
  // A lint whose rule accepts no exception rejects every allowlist row rather
  // than reporting it as stale, so a row can never look like a pending waiver.
  if (!definition.allowCodes.length)
    exceptions?.allow.forEach((row, index) =>
      outcome.findings.push({
        code: ALLOWLIST_NOT_PERMITTED,
        path: allowlistPath,
        line: 1,
        pointer: `/allow/${index}`,
        message: `${lint} accepts no exceptions; remove the row for ${row.file} and fix the content instead.`,
      }),
    );
  if (outcome.findings.length) {
    outcome.notes.push(`${lint} not run: its configuration did not validate, so no content was examined`);
    return outcome;
  }

  const boundaries = submodules.map((tree) => tree.replaceAll('\\', '/').replace(/\/+$/u, ''));
  for (const tree of boundaries)
    outcome.notes.push(`${tree}/ not searched; it is a submodule owned by another repository`);
  const inScope = files.filter((file) => {
    const normalized = file.replaceAll('\\', '/');
    return !boundaries.some((tree) => normalized === tree || normalized.startsWith(`${tree}/`));
  });
  const excluded = applyExclusions({
    lint,
    files: inScope,
    exclude: settings.config.exclude,
    configPath,
    walked: true,
  });

  const collected = definition.collect({
    files: excluded.files,
    read,
    repoRoot,
    config: settings.config,
    configPath,
    allowlistPath,
  });
  const complete = !collected.findings.some(({ code }) => INCOMPLETE.has(code));
  const allowed = applyAllowlist(collected, {
    allow: exceptions.allow,
    allowCodes: definition.allowCodes,
    configPath: allowlistPath,
    complete,
  });

  outcome.skipped = collected.skipped;
  outcome.summary = collected.summary;
  outcome.notes.push(...excluded.notes, ...allowed.notes);
  outcome.findings.push(...allowed.findings);
  if (collected.skipped || !complete) {
    if (settings.config.exclude.length) {
      outcome.notes.push(
        `exclusion staleness not judged: the lint was ${collected.skipped ? 'skipped' : 'incomplete'}`,
      );
    }
  } else {
    outcome.findings.push(...excluded.findings);
  }
  return outcome;
}
