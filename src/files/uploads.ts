import { randomBytes } from 'node:crypto';
import { access, constants, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ms from 'ms';
import { decodeCookbookFile } from '../api/index.js';
import { MAX_IMAGE_BYTES, sniffImage } from './image-source.js';

export const MAX_UPLOAD_BYTES = MAX_IMAGE_BYTES;

const LINK_LIFETIME = ms('15m');

export type Uploads = ReturnType<typeof createUploads>;

/**
 * Files sent by clients that do not share a disk with the server.
 * Example: `createLink()` gives a URL and a `source`; once the file is sent to the URL,
 * `resolve(source)` is its local path until it is `keep` milliseconds old.
 */
export function createUploads({ dir, url, keep }: { dir: string; url: string; keep: number }) {
  /** Unused links: token to expiry time. */
  const links = new Map<string, number>();

  return {
    async createLink() {
      await prune(dir, keep);
      for (const [token, expires] of links) if (expires <= Date.now()) links.delete(token);
      const token = randomBytes(24).toString('base64url');
      const expires = Date.now() + LINK_LIFETIME;
      links.set(token, expires);
      return {
        url: `${url}/uploads/${token}`,
        source: `${REFERENCE}${token}`,
        expires: new Date(expires).toISOString(),
      };
    },

    /**
     * Takes a link out of use while its file arrives, or returns undefined if it is not valid.
     * A file that is refused gives the link back with `release`, so the client can try again.
     */
    claim(token: string) {
      const expires = links.get(token);
      links.delete(token);
      if (!expires || expires <= Date.now()) return undefined;
      return {
        release: () => void links.set(token, expires),
        async save(bytes: Buffer) {
          const type = fileType(bytes);
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const path = join(dir, token);
          await writeFile(`${path}.part`, bytes, { mode: 0o600 });
          await rename(`${path}.part`, path);
          return { source: `${REFERENCE}${token}`, type, bytes: bytes.length };
        },
      };
    },

    async resolve(source: string) {
      const token = source.slice(REFERENCE.length);
      const path = join(dir, token);
      const age = TOKEN.test(token) ? await fileAge(path) : undefined;
      if (age === undefined || age > keep) {
        throw new Error(`No uploaded file for ${source}: it was not sent yet, or it has expired`);
      }
      return path;
    },
  };
}

/** Turns an upload reference into a local path; paths and URLs pass through. */
export async function resolveSource(uploads: Uploads | undefined, source: string) {
  if (source.startsWith(REFERENCE)) {
    if (!uploads) throw new Error('File uploads are not enabled on this server');
    return uploads.resolve(source);
  }
  if (uploads && source.startsWith('/')) {
    await access(source, constants.R_OK).catch(() => {
      throw new Error(
        `The server cannot read ${source}. ` +
          'If the file is on your machine, send it with upload_file',
      );
    });
  }
  return source;
}

//#region helpers
const REFERENCE = 'upload:';
const TOKEN = /^[\w-]{32}$/;

/** Throws unless a tool could use the file. */
function fileType(bytes: Buffer) {
  const image = sniffImage(bytes);
  if (image) return image;
  try {
    decodeCookbookFile(bytes);
    return 'cookbook';
  } catch {
    throw new Error('Not a jpg, png or webp image, or a .cookbook file');
  }
}

async function prune(dir: string, keep: number) {
  const files = await readdir(dir).catch(() => []);
  for (const file of files) {
    const path = join(dir, file);
    // only files this module wrote: the folder is configurable and may hold others
    if (!TOKEN.test(file.replace(/\.part$/, ''))) continue;
    if (((await fileAge(path)) ?? 0) > keep) await rm(path, { force: true });
  }
}

function fileAge(path: string) {
  return stat(path).then(
    ({ mtimeMs }) => Date.now() - mtimeMs,
    () => undefined,
  );
}
//#endregion
