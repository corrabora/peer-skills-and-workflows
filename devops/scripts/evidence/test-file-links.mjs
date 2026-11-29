// Whether a test fixture may create a file symbolic link. Rows that plant a
// link where a lock or a retained record stood probe their own fixture's file
// system first, so a host that withholds the privilege skips them visibly
// instead of failing for a reason the collector never caused.
import fs from 'node:fs';
import path from 'node:path';

/** The skip reason of a row whose file symbolic link this host cannot create. */
export const LINK_PRIVILEGE = 'creating a symbolic link needs a privilege here';

/**
 * Whether a file symbolic link can be created in `directory`, tried at a
 * disposable path there. A row calls it on its own fixture's file system
 * before it replaces anything. Only `EPERM`, a missing privilege, answers no;
 * any other failure is a setup error and throws. The probe and its target are
 * removed either way.
 */
export function fileLinksAllowed(directory) {
  const target = path.join(directory, 'file link probe target');
  const link = path.join(directory, 'file link probe');
  fs.writeFileSync(target, '');
  try {
    fs.symlinkSync(target, link, 'file');
    return true;
  } catch (error) {
    if (error.code === 'EPERM') return false;
    throw error;
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(target, { force: true });
  }
}
