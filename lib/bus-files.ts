/** The content type an attachment is stored under, by its file extension. */
export const FILE_EXT = /\.(png|jpe?g|gif|webp|txt)$/i;

// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime file extension
const FILE_TYPES: Record<string, string | undefined> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8" };

export function fileType(name: string): string {
  const ext = String(name).slice(String(name).lastIndexOf(".")).toLowerCase();
  return FILE_TYPES[ext] || "application/octet-stream";
}
