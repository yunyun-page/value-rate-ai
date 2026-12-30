import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SrOnlyContext, ToggleGroup } from '../apps/web/src/components/a11y/index.ts';

describe('shared a11y helpers', () => {
  it('ToggleGroup renders role="group" with aria-label and forwards attributes', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ToggleGroup,
        { 'aria-label': '목록 표시 방식', className: 'inline-flex' },
        React.createElement('button', { type: 'button', 'aria-pressed': true }, '카드'),
        React.createElement('button', { type: 'button', 'aria-pressed': false }, '원장 표')
      )
    );

    assert.match(html, /role="group"/);
    assert.match(html, /aria-label="목록 표시 방식"/);
    assert.match(html, /class="inline-flex"/);
    assert.match(html, /aria-pressed="true"/);
    assert.match(html, /aria-pressed="false"/);
  });

  it('ToggleGroup supports aria-labelledby', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ToggleGroup,
        { 'aria-labelledby': 'group-heading' },
        React.createElement('button', { type: 'button' }, '옵션')
      )
    );

    assert.match(html, /role="group"/);
    assert.match(html, /aria-labelledby="group-heading"/);
  });

  it('SrOnlyContext appends a visually hidden span with a leading space separator', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        'a',
        { href: '/calculator' },
        '손익분기',
        React.createElement(SrOnlyContext, null, 'GPT-4o')
      )
    );

    assert.equal(html, '<a href="/calculator">손익분기<span class="sr-only"> GPT-4o</span></a>');
  });

  it('SrOnlyContext omits rendering when children is empty', () => {
    const html = renderToStaticMarkup(React.createElement(SrOnlyContext, null, ''));
    assert.equal(html, '');
  });
});
