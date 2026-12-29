import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";

export interface TelegramMediaInput {
  filename: string;
  /** Null selects a prepared file. Inline text never touches the filesystem. */
  text: string | null;
}

const formats = {
  jpg: ["photo", "image/jpeg"],
  jpeg: ["photo", "image/jpeg"],
  png: ["photo", "image/png"],
  mp4: ["video", "video/mp4"],
  pdf: ["document", "application/pdf"],
  txt: ["document", "text/plain"],
  md: ["document", "text/markdown"],
  csv: ["document", "text/csv"],
} as const;

export type MediaKind = (typeof formats)[keyof typeof formats][0];
// The PLAIOS web server excludes .agent-os/data from its static file roots.
export const DEFAULT_OUTBOX = ".agent-os/data/telegram/outbox";
export const INLINE_BYTES = 64 * 1024;
const PHOTO_BYTES = 10_000_000;
const FILE_BYTES = 50_000_000;

export class AttachmentError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function parseAttachment(input: TelegramMediaInput) {
  const name = input?.filename;
  if (typeof name !== "string" || !/^[\p{L}\d][\p{L}\d _-]{0,89}\.[a-z\d]{2,4}$/iu.test(name)
    || /(?:^|[-_ ])(?:env|dotenv|passwords?|secrets?|credentials?|id_rsa)(?:[._ -]|$)/i.test(name)
    || !Object.hasOwn(input, "text")
    || Object.keys(input).some((key) => key !== "filename" && key !== "text")) {
    throw new AttachmentError("INVALID_INPUT", "Pass a plain export filename with a single extension and no path or recipient.");
  }
  const extension = name.split(".")[1]!.toLowerCase() as keyof typeof formats;
  if (!Object.hasOwn(formats, extension)) {
    throw new AttachmentError("UNSUPPORTED_FORMAT", "Supported extensions are jpg, jpeg, png, mp4, pdf, txt, md and csv.");
  }
  const [kind, mime] = formats[extension];
  if (input.text != null && (!mime.startsWith("text/") || typeof input.text !== "string" || !input.text.trim())) {
    throw new AttachmentError("INVALID_TEXT", "Provide nonempty inline text only for TXT, MD or CSV. For a prepared export use null.");
  }
  return { name, kind, mime, text: input.text };
}

export function validateOutbox(directory: string): string {
  if (directory === DEFAULT_OUTBOX) return directory;
  if (typeof directory !== "string" || directory.length > 180
    || !directory.split("/").every((part) => /^[a-z0-9][a-z0-9_-]{0,59}$/i.test(part))) {
    throw new Error("Telegram media requires a dedicated relative outbox directory inside the project.");
  }
  return directory;
}

/** Never follow links, open devices or let a growing file defeat the memory cap. */
async function readExport(cwd: string, directory: string, name: string, limit: number, signal: AbortSignal) {
  let folder = await realpath(cwd);
  for (const part of directory.split("/")) {
    folder = join(folder, part);
    if (!(await lstat(folder)).isDirectory()) throw new Error("Unsafe directory");
  }
  const path = join(folder, name);
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || await realpath(path) !== path) throw new Error("Unsafe file");

  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino
      || await realpath(path) !== path) throw new Error("Changed file");
    if (stat.size > limit) throw new AttachmentError("FILE_TOO_LARGE", "Export exceeds the Telegram size limit for this format.");
    const bytes = new Uint8Array(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Incomplete file");
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.nlink !== 1) throw new Error("Changed file");
    return bytes;
  } finally {
    await file.close();
  }
}

function matchesFormat(bytes: Buffer, mime: string): boolean {
  if (mime === "image/png") return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (mime === "image/jpeg") return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  if (mime === "application/pdf") return bytes.subarray(0, 5).toString("latin1") === "%PDF-";
  if (mime === "video/mp4") return bytes.subarray(4, 8).toString("latin1") === "ftyp";
  return isUtf8(bytes) && !bytes.includes(0)
    && !/(?:-----BEGIN [\w ]*PRIVATE KEY-----|(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET)\s*[=:]\s*\S)/i.test(bytes.toString("utf8"));
}

export async function makeUpload(
  attachment: ReturnType<typeof parseAttachment>,
  cwd: string,
  directory: string,
  token: string,
  signal: AbortSignal,
): Promise<Blob> {
  const { name, text, mime, kind } = attachment;
  if (text != null && Buffer.byteLength(text) > INLINE_BYTES) {
    throw new AttachmentError("TEXT_TOO_LARGE", "Inline text exceeds 64 KiB. Shorten it or prepare a file in the outbox.");
  }
  const bytes = text != null
    ? new TextEncoder().encode(text)
    : await readExport(cwd, directory, name, kind === "photo" ? PHOTO_BYTES : FILE_BYTES, signal);
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!view.length || view.includes(token) || !matchesFormat(view, mime)) {
    throw new AttachmentError("INVALID_EXPORT", "Use a nonempty export matching its file extension and free of credentials.");
  }
  return new Blob([bytes], { type: mime });
}
