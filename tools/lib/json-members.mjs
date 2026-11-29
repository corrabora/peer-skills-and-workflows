// The one scan for a member name that a JSON object repeats, shared by the
// evidence metadata reader and the quality-configuration reader. `JSON.parse`
// keeps only the last of repeated members, so the text itself is read.

/**
 * The first member name that one object of `text` repeats, as
 * `{ name, position, path }`, or null when none does. `name` is the decoded
 * name, so `"path"` and `"\u0070ath"` are one member; `position` is the index of
 * the repeated name's opening quote; `path` holds the decoded steps from the
 * root to the repeated member: names for objects and indexes for arrays.
 *
 * `text` must already be known to be one valid JSON value. One linear pass
 * tracks the open containers and whether a string is in a member-name
 * position, with an explicit stack, so nesting of any depth is scanned
 * without recursion.
 */
export function repeatedMember(text) {
  // One entry per open container: the names an object has seen and its current
  // step, or no names and the current index for an array.
  const open = [];
  let expectName = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      let end = index + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (expectName) {
        const container = open.at(-1);
        const name = JSON.parse(text.slice(index, end + 1));
        if (container.names.has(name))
          return { name, position: index, path: [...open.slice(0, -1).map((outer) => outer.step), name] };
        container.names.add(name);
        container.step = name;
        expectName = false;
      }
      index = end;
    } else if (char === '{') {
      open.push({ names: new Set(), step: null });
      expectName = true;
    } else if (char === '[') {
      open.push({ names: null, step: 0 });
    } else if (char === '}' || char === ']') {
      open.pop();
      expectName = false;
    } else if (char === ',') {
      const container = open.at(-1);
      if (container.names) expectName = true;
      else container.step += 1;
    }
  }
  return null;
}
