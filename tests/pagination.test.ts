import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePaginationSummary,
  DESKTOP_BREAKPOINT_PX,
  DESKTOP_PAGE_SIZE,
  getPageSizeForWidth,
  MOBILE_PAGE_SIZE,
} from '../apps/web/src/lib/pagination.ts';

describe('progressive pagination helpers', () => {
  it('returns 12 below 768px and 20 at 768px or wider', () => {
    assert.equal(getPageSizeForWidth(390), MOBILE_PAGE_SIZE);
    assert.equal(getPageSizeForWidth(DESKTOP_BREAKPOINT_PX - 1), 12);
    assert.equal(getPageSizeForWidth(DESKTOP_BREAKPOINT_PX), DESKTOP_PAGE_SIZE);
    assert.equal(getPageSizeForWidth(1280), 20);
  });

  it('computes displayed, remaining, and nextChunk counts accurately', () => {
    assert.deepEqual(computePaginationSummary(51, 12, 12), {
      displayedCount: 12,
      remainingCount: 39,
      nextChunk: 12,
      hasMore: true,
    });

    assert.deepEqual(computePaginationSummary(19, 12, 12), {
      displayedCount: 12,
      remainingCount: 7,
      nextChunk: 7,
      hasMore: true,
    });

    assert.deepEqual(computePaginationSummary(19, 20, 20), {
      displayedCount: 19,
      remainingCount: 0,
      nextChunk: 0,
      hasMore: false,
    });

    assert.deepEqual(computePaginationSummary(0, 12, 12), {
      displayedCount: 0,
      remainingCount: 0,
      nextChunk: 0,
      hasMore: false,
    });
  });
});
