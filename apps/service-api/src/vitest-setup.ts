/**
 * Turns off cache logging (the HIT/MISS/STALE lines from the R2 and KV cache wrappers) for every
 * test file. Production keeps it on; in tests that exercise the caches it prints a line per lookup.
 */
import { vi } from 'vitest';

vi.mock(import('#lib/resources/constants'), async (importOriginal) => ({
  ...(await importOriginal()),
  getEnableCacheLogging: () => false,
}));
