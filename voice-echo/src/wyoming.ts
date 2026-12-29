const NEWLINE = 0x0a;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface WyomingEvent {
  type: string;
  data: Record<string, unknown>;
  payload: Buffer;
}

export function encodeEvent(type: string, data?: Record<string, unknown>, payload?: Buffer): Buffer {
  const body = data ? Buffer.from(JSON.stringify(data)) : Buffer.alloc(0);
  const header = {
    type,
    version: "1.5.4",
    ...(body.length ? { data_length: body.length } : {}),
    ...(payload?.length ? { payload_length: payload.length } : {}),
  };

  return Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`),
    body,
    payload ?? Buffer.alloc(0),
  ]);
}

/** Cuts a TCP byte stream into Wyoming events: a JSON header line, then optional JSON data, then an optional payload. */
export class WyomingReader {
  private pending: Buffer = Buffer.alloc(0);

  feed(bytes: Buffer): WyomingEvent[] {
    this.pending = Buffer.concat([this.pending, bytes]);
    const events: WyomingEvent[] = [];

    for (let event = this.next(); event; event = this.next()) events.push(event);

    return events;
  }

  private next(): WyomingEvent | undefined {
    const headerEnd = this.pending.indexOf(NEWLINE);

    if (headerEnd < 0) {
      if (this.pending.length > MAX_HEADER_BYTES) {
        throw new Error("Wyoming header is too long");
      }

      return undefined;
    }

    const header = JSON.parse(this.pending.toString("utf8", 0, headerEnd)) as Record<string, unknown>;
    const dataLength = bodyLength(header.data_length);
    const payloadLength = bodyLength(header.payload_length);
    const dataStart = headerEnd + 1;
    const payloadStart = dataStart + dataLength;
    const end = payloadStart + payloadLength;

    if (this.pending.length < end) return undefined;

    const data = dataLength ? JSON.parse(this.pending.toString("utf8", dataStart, payloadStart)) as object : {};
    const payload = Buffer.from(this.pending.subarray(payloadStart, end));
    this.pending = this.pending.subarray(end);

    return {
      type: String(header.type),
      data: { ...(header.data as object | undefined), ...data },
      payload,
    };
  }
}

function bodyLength(value: unknown): number {
  const length = Number(value ?? 0);

  if (!Number.isInteger(length) || length < 0 || length > MAX_BODY_BYTES) {
    throw new Error("Wyoming event has an invalid length");
  }

  return length;
}
