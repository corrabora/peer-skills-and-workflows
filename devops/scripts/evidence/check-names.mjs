// Check names become log file basenames on every supported platform.
// Keep path syntax and Windows device names out before capture has effects.
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

/** Refuse a registry whose check names cannot safely name portable log files. */
export function requirePortableCheckNames(registry) {
  for (const check of registry) {
    if (typeof check?.name !== 'string' || !SEGMENT.test(check.name) || DEVICE.test(check.name)) {
      throw Object.assign(new Error(`check name ${String(check?.name)} must be a portable file-name segment`), {
        code: 'registry-name',
      });
    }
  }
}
