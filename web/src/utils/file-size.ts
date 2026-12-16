import { BYTES_PER_KB, BYTES_PER_MB } from '../constants';

/** A file size as "840 KB" or "1.2 MB". */
export function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_MB) return `${Math.max(1, Math.round(bytes / BYTES_PER_KB))} KB`;
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}
