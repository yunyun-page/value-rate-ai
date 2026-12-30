import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LiveStatus } from '../apps/web/src/components/LiveStatus.tsx';

describe('LiveStatus component', () => {
  it('stays persistently mounted with ARIA22 attributes even when message is empty', () => {
    const html = renderToStaticMarkup(React.createElement(LiveStatus, { message: '' }));
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /aria-atomic="true"/);
    assert.match(html, /class="sr-only"/);
  });

  it('suppresses initial-mount text when visuallyHidden is true (default announceOnMount=false)', () => {
    const html = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: '초기 카운트 10개',
        visuallyHidden: true,
      })
    );
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /class="sr-only"/);
    assert.equal(html.includes('초기 카운트 10개'), false);
  });

  it('renders visible status text immediately on mount when visuallyHidden is false', () => {
    const html = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: '벤치마크 미집계 안내',
        className: 'bg-caution-bg text-xs',
      })
    );
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /aria-atomic="true"/);
    assert.match(html, /class="bg-caution-bg text-xs"/);
    assert.equal(html.includes('벤치마크 미집계 안내'), true);
  });

  it('allows explicit announceOnMount=true for visuallyHidden live regions', () => {
    const html = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: '즉시 안내',
        visuallyHidden: true,
        announceOnMount: true,
      })
    );
    assert.match(html, /class="sr-only"/);
    assert.equal(html.includes('즉시 안내'), true);
  });

  it('supports optional role="alert" with assertive politeness', () => {
    const html = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: '긴급 오류',
        role: 'alert',
      })
    );
    assert.match(html, /role="alert"/);
    assert.match(html, /aria-live="assertive"/);
    assert.match(html, /aria-atomic="true"/);
    assert.equal(html.includes('긴급 오류'), true);
  });
});
