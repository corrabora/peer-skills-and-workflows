// NDJSON trace line framing shared by all engine adapters.
// Skips blank lines, decodes each non-empty line, accepts only non-null,
// non-array JSON objects as trace events, and retains malformed or non-object
// lines as `{ unparsed }`.

export function parseJsonLines(text) {
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) events.push(parsed);
      else events.push({ unparsed: line });
    } catch {
      events.push({ unparsed: line });
    }
  }
  return events;
}
