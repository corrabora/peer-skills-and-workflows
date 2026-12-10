const REQUEST_OPEN = '<USER_REQUEST>\n';
const REQUEST_CLOSE = '\n</USER_REQUEST>';
const METADATA_OPEN = '\n<ADDITIONAL_METADATA>\n';

// Native USER_INPUT records wrap the request before optional runtime metadata.
export function antigravityRequestText(content) {
  if (typeof content !== 'string' || !content.startsWith(REQUEST_OPEN)) return null;
  const end = content.indexOf(REQUEST_CLOSE, REQUEST_OPEN.length);
  if (end < 0 || end !== content.lastIndexOf(REQUEST_CLOSE)) return null;
  const suffix = content.slice(end + REQUEST_CLOSE.length);
  if (suffix !== '' && !suffix.startsWith(METADATA_OPEN)) return null;
  return content.slice(REQUEST_OPEN.length, end);
}
