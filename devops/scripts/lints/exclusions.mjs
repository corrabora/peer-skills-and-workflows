// Per-lint exclusions, applied to the candidate file list before any content
// is read, so nothing in an excluded tree produces a notice of its own.
//
// Globs use the bounded syntax the configuration validates: `*` within one
// path segment, `?` for one code point, and `**` as a whole segment spanning
// zero or more segments. A row that covers a whole directory prunes it and is
// noted once; a narrower row excludes matching files one by one. A row that
// matches nothing in a completed traversal is stale and fails: an exclusion
// leaves in the same change as the content it covered.

export const EXCLUSION_STALE = 'exclusion-stale';

// Match one segment against one path part, both split into code points.
// Retry only the latest star, extending its run by one code point each time.
// Work is bounded by the segment length times the part length for nonempty
// inputs. An empty part only needs a scan of the remaining stars.
function segmentMatches(segment, part) {
  let token = 0;
  let point = 0;
  let star = -1;
  let starEnd = 0;
  while (point < part.length) {
    const symbol = segment[token];
    if (symbol === '*') {
      star = token++;
      starEnd = point;
    } else if (symbol === '?' || symbol === part[point]) {
      token++;
      point++;
    } else if (star !== -1) {
      token = star + 1;
      point = ++starEnd;
    } else return false;
  }
  while (segment[token] === '*') token++;
  return token === segment.length;
}

/** A matcher for repository-relative, forward-slash paths. */
function compile(glob) {
  const segments = glob.split('/').map((pattern) => (pattern === '**' ? null : [...pattern]));
  return (path) => {
    const parts = path.split('/').map((text) => [...text]);
    const width = parts.length + 1;
    // Explore reachable states without recursion. Memoize visits so each
    // (segment, part) state is expanded at most once.
    const pending = [[0, 0]];
    const visited = new Set();
    while (pending.length) {
      const [from, at] = pending.pop();
      if (from === segments.length) {
        if (at === parts.length) return true;
        continue;
      }
      const state = from * width + at;
      if (visited.has(state)) continue;
      visited.add(state);
      const segment = segments[from];
      if (segment === null) {
        // A globstar can consume one part or end without consuming one.
        if (at < parts.length) pending.push([from, at + 1]);
        pending.push([from + 1, at]);
      } else if (at < parts.length && segmentMatches(segment, parts[at])) pending.push([from + 1, at + 1]);
    }
    return false;
  };
}

/** Every directory that contains at least one of `files`. */
function directories(files) {
  const found = new Set();
  for (const file of files) {
    const parts = file.split('/');
    for (let length = 1; length < parts.length; length++) found.add(parts.slice(0, length).join('/'));
  }
  return [...found].sort();
}

/**
 * Apply validated `exclude` rows of `lint` from `configPath` to `files`.
 * Returns the files left to read, stale-row findings when `walked` is true,
 * and notes naming what each row excluded and why.
 */
export function applyExclusions({ lint, files, exclude = [], configPath, walked }) {
  const normalized = files.map((file) => ({ original: file, path: file.replaceAll('\\', '/') }));
  const paths = normalized.map(({ path }) => path);
  const dirs = directories(paths);
  const excluded = new Set();
  const findings = [];
  const notes = [];

  exclude.forEach(({ glob, reason }, index) => {
    const pointer = `/exclude/${index}`;
    const whole = compile(glob.endsWith('/**') ? glob.slice(0, -3) : glob);
    const pruned = dirs.filter(
      (dir) => whole(dir) && !dirs.some((outer) => outer !== dir && dir.startsWith(`${outer}/`) && whole(outer)),
    );
    const inPruned = (path) => pruned.some((dir) => path.startsWith(`${dir}/`));
    const matchesFile = compile(glob);
    let consumed = false;
    for (const dir of pruned) {
      consumed = true;
      notes.push(`${lint}: ${dir}/ not searched; excluded by ${configPath} ${pointer} (${reason})`);
    }
    for (const path of paths) {
      if (inPruned(path)) {
        excluded.add(path);
        continue;
      }
      if (!matchesFile(path)) continue;
      consumed = true;
      excluded.add(path);
      notes.push(`${lint}: ${path} excluded by ${configPath} ${pointer} (${reason})`);
    }
    if (walked && !consumed) {
      findings.push({
        code: EXCLUSION_STALE,
        path: configPath,
        line: 1,
        pointer,
        message: `exclusion ${glob} matches no file this lint reads; remove it with the content it covered`,
      });
    }
  });

  return {
    files: normalized.filter(({ path }) => !excluded.has(path)).map(({ original }) => original),
    findings,
    notes,
  };
}
