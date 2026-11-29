// How a lint test stands in for a package of its development toolchain in a
// child process: a toolchain that is not installed, its packages unresolvable,
// so nothing depends on removing an installed package; or a package whose
// parser fails when called, so a reader's failure can be shown without input
// that happens to break today's parser.

/**
 * The Node arguments that preload, in a child process, a resolver under which
 * every module request matching `pattern` fails as an uninstalled package does
 * (`MODULE_NOT_FOUND`, with Node's `Cannot find module '<request>'` message),
 * and every other request resolves as before. Place them
 * before the child's script or `-e` program.
 */
export function unresolvableModules(pattern) {
  const preload = `import Module from 'node:module';
const unresolvable = new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(pattern.flags)});
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (unresolvable.test(request)) {
    throw Object.assign(new Error("Cannot find module '" + request + "'"), { code: 'MODULE_NOT_FOUND' });
  }
  return resolve.call(this, request, ...rest);
};`;
  return ['--import', `data:text/javascript,${encodeURIComponent(preload)}`];
}

/**
 * The Node arguments that preload, in a child process, a stand-in for every
 * package loaded through `require` (`createRequire` included) whose request
 * matches `pattern`: a copy of the package's exports whose `name` export
 * throws an error with `message` when called. The rest of the package is the
 * real one, and an ES-module package's namespace, which cannot be changed, is
 * copied the same way. Place them before the child's script or `-e` program.
 */
export function throwingExport(pattern, name, message) {
  const preload = `import Module from 'node:module';
const matching = new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(pattern.flags)});
const load = Module._load;
Module._load = function (request, ...rest) {
  const real = load.call(this, request, ...rest);
  if (!matching.test(request)) return real;
  return { ...real, ${JSON.stringify(name)}: () => { throw new Error(${JSON.stringify(message)}); } };
};`;
  return ['--import', `data:text/javascript,${encodeURIComponent(preload)}`];
}
