// Verification children run without inherited Git routing or settings.
/** A copy of `env` with every Git variable removed; the caller's environment is unchanged. */
export function verificationEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
}
