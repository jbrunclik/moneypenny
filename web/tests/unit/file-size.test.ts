import { describe, expect, it } from 'vitest';
import { formatFileSize } from '@/utils/file-size';

describe('formatFileSize', () => {
  it.each([
    [10, '1 KB'],
    [840 * 1024, '840 KB'],
    [1.2 * 1024 * 1024, '1.2 MB'],
  ])('%d bytes -> %s', (bytes, expected) => {
    expect(formatFileSize(bytes)).toBe(expected);
  });
});
