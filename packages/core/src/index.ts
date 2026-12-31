/**
 * @value-rate/core — Shared domain engine entry point.
 * Web islands, CLI/SDK, and the MCP server import pricing/calculator/optimizer from here
 * so every surface uses the same engine (PromptSpend single-engine pattern).
 */
export * from '../../../shared/pricing.js';
export * from '../../../shared/calculator.js';
export * from '../../../shared/optimizer.js';
export * from '../../../shared/drift.js';
export * from '../../pricing-core/src/index.js';
export {
  STANDARD_SUPPLY_WORKLOAD,
  calcSupplyCostPerIntelligence,
  calcValueIndex,
  repriceEmpiricalTaskCost,
  type ValueFormulaMode,
} from '../../pricing-core/src/cost.js';
