import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_UPLOAD_BYTES, type Uploads } from '../files/uploads.js';

/** Receives one file at `PUT` or `POST /uploads/<token>`; the token is the only credential. */
export async function receiveUpload(
  req: IncomingMessage,
  res: ServerResponse,
  uploads: Uploads,
  token: string,
) {
  const reply = (status: number, body: object) => {
    // the rest of a refused body is never read, so the connection cannot be reused
    if (!req.complete) res.setHeader('connection', 'close');
    res.writeHead(status, { 'content-type': 'application/json' }).end(`${JSON.stringify(body)}\n`);
  };
  if (req.method !== 'PUT' && req.method !== 'POST') {
    res.setHeader('allow', 'PUT, POST');
    return reply(405, { error: 'Send the file with PUT or POST' });
  }
  const upload = uploads.claim(token);
  if (!upload) {
    return reply(404, { error: 'Unknown, used or expired link; get another from upload_file' });
  }
  let bytes: Buffer | undefined;
  try {
    bytes = await readBody(req);
  } catch {
    // the client hung up
    upload.release();
    return res.destroy();
  }
  if (!bytes) {
    upload.release();
    return reply(413, { error: `File is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` });
  }
  try {
    return reply(201, await upload.save(bytes));
  } catch (err) {
    upload.release();
    return reply(422, { error: err instanceof Error ? err.message : String(err) });
  }
}

/** The request body, or undefined once it passes the size limit. */
async function readBody(req: IncomingMessage) {
  if (Number(req.headers['content-length']) > MAX_UPLOAD_BYTES) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  // `destroyOnReturn: false` keeps the socket open for the error reply
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_UPLOAD_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
