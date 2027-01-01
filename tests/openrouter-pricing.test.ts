import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isStandardServiceTier,
  openRouterSupplyScore100m,
  parseOpenRouterRatePer1M,
  selectCheapestOpenRouterEndpoint,
} from '../scripts/openrouter-pricing.ts';

describe('OpenRouter pricing helpers', () => {
  it('converts per-token prices to per-1M rates with 6-decimal precision', () => {
    assert.equal(parseOpenRouterRatePer1M('0.00000015'), 0.15);
    assert.equal(parseOpenRouterRatePer1M('0.000000003'), 0.003);
    assert.equal(parseOpenRouterRatePer1M(0.0000012345678), 1.234568);
  });

  it('applies endpoint discount as a ratio subtracted from the listed price', () => {
    assert.equal(parseOpenRouterRatePer1M('0.00000003', 0.8), 0.006);
    assert.equal(parseOpenRouterRatePer1M('0.00000003', '0.5'), 0.015);
    assert.equal(parseOpenRouterRatePer1M('0.000001', 0.429), 0.571);
  });

  it('clamps discounts and ignores missing, invalid, or negative discount values', () => {
    assert.equal(parseOpenRouterRatePer1M('0.000001', 1.5), 0);
    assert.equal(parseOpenRouterRatePer1M('0.000001', -0.2), 1);
    assert.equal(parseOpenRouterRatePer1M('0.000001', null), 1);
    assert.equal(parseOpenRouterRatePer1M('0.000001', 'not-a-number'), 1);
  });

  it('rejects missing, negative, or non-finite prices', () => {
    assert.equal(parseOpenRouterRatePer1M(null), null);
    assert.equal(parseOpenRouterRatePer1M(''), null);
    assert.equal(parseOpenRouterRatePer1M('-0.000001'), null);
    assert.equal(parseOpenRouterRatePer1M('NaN'), null);
  });

  it('treats only standard/default/empty service tiers as standard routing', () => {
    assert.equal(isStandardServiceTier(null), true);
    assert.equal(isStandardServiceTier(undefined), true);
    assert.equal(isStandardServiceTier(''), true);
    assert.equal(isStandardServiceTier('standard'), true);
    assert.equal(isStandardServiceTier(' Standard '), true);
    assert.equal(isStandardServiceTier('default'), true);
    assert.equal(isStandardServiceTier('flex'), false);
    assert.equal(isStandardServiceTier('priority'), false);
  });

  it('scores the 100M supply workload with 97% cache and cached rate fallback to input', () => {
    assert.equal(
      Math.round(
        openRouterSupplyScore100m({
          inputPer1M: 0.15,
          cachedInputPer1M: 0.003,
          outputPer1M: 0.6,
        }) * 1000
      ) / 1000,
      1.341
    );
    assert.equal(
      openRouterSupplyScore100m({
        inputPer1M: 2,
        cachedInputPer1M: null,
        outputPer1M: 10,
      }),
      210
    );
    assert.equal(
      openRouterSupplyScore100m({
        inputPer1M: null,
        cachedInputPer1M: 0,
        outputPer1M: 1,
      }),
      Number.POSITIVE_INFINITY
    );
  });

  it('selects the cheapest endpoint by supply workload and prefers ZDR on ties', () => {
    const expensive = {
      hostId: 'expensive',
      inputPer1M: 1,
      cachedInputPer1M: 0.1,
      outputPer1M: 2,
      zdr: true,
    };
    const cheapest = {
      hostId: 'cheapest',
      inputPer1M: 0.5,
      cachedInputPer1M: 0.05,
      outputPer1M: 1,
      zdr: false,
    };
    assert.equal(
      selectCheapestOpenRouterEndpoint([expensive, cheapest])?.hostId,
      'cheapest'
    );

    const tieNonZdr = {
      hostId: 'tie-nonzdr',
      inputPer1M: 0.5,
      cachedInputPer1M: 0.05,
      outputPer1M: 1,
      zdr: false,
    };
    const tieZdr = {
      hostId: 'tie-zdr',
      inputPer1M: 0.5,
      cachedInputPer1M: 0.05,
      outputPer1M: 1,
      zdr: true,
    };
    assert.equal(
      selectCheapestOpenRouterEndpoint([tieNonZdr, tieZdr])?.hostId,
      'tie-zdr'
    );
    assert.equal(selectCheapestOpenRouterEndpoint([]), null);
  });
});
