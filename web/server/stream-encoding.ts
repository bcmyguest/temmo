// Compresses the /api/events stream. Brotli's 4 MB window spans the previous snapshot, so a repeated one costs almost nothing.
import { constants, createBrotliCompress, createGzip } from "node:zlib";

const BROTLI = { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 22 } };

/** The encoding to use for an Accept-Encoding header: br, then gzip, else null. */
export function streamEncoding(accept: string | null): "br" | "gzip" | null {
  const accepted = new Set((accept ?? "").toLowerCase().split(",").flatMap(part => {
    const [name, ...params] = part.split(";").map(item => item.trim());
    return params.some(item => /^q=0(\.0*)?$/.test(item)) ? [] : [name];
  }));
  return accepted.has("br") ? "br" : accepted.has("gzip") ? "gzip" : null;
}

/** The body compressed, flushed whenever the source pauses so a frame never waits for the next one. */
export function compressStream(body: ReadableStream<Uint8Array>, encoding: "br" | "gzip"): ReadableStream<Uint8Array> {
  const zip = encoding === "br" ? createBrotliCompress(BROTLI) : createGzip();
  const flushKind = encoding === "br" ? constants.BROTLI_OPERATION_FLUSH : constants.Z_SYNC_FLUSH;
  const reader = body.getReader();
  let flushing: NodeJS.Immediate | null = null;
  const stop = () => {
    if (flushing) clearImmediate(flushing);
    zip.destroy();
  };
  return new ReadableStream({
    start(controller) {
      let done = false;
      const finish = (error?: Error) => {
        if (done) return;
        done = true;
        if (error) controller.error(error);
        else controller.close();
      };
      zip.on("data", (chunk: Buffer) => { if (!done) controller.enqueue(chunk); });
      zip.on("end", () => finish());
      zip.on("error", finish);
      void (async () => {
        try {
          for (;;) {
            const next = await reader.read();
            if (zip.destroyed) return;
            if (next.done) break;
            zip.write(next.value);
            flushing ??= setImmediate(() => { flushing = null; if (!zip.destroyed) zip.flush(flushKind); });
          }
          zip.end();
        } catch (error) {
          stop();
          finish(error as Error);
        }
      })();
    },
    cancel(reason) {
      stop();
      return reader.cancel(reason);
    },
  });
}
