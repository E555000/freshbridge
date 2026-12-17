import { describe, expect, it, vi } from 'vitest';
import { createPool } from './pool.js';

describe('database pool', () => {
  it('reports a dropped idle connection instead of crashing the process', async () => {
    const onIdleError = vi.fn();
    const pool = createPool('postgresql://unused:unused@127.0.0.1:1/unused', onIdleError);
    const failure = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', failure, undefined as never)).not.toThrow();
    expect(onIdleError.mock.calls[0]?.[0]).toBe(failure);
    await pool.end();
  });
});
