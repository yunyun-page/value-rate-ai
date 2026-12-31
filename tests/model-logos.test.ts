import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ModelsDatasetSchema } from '../shared/schema.ts';
import {
  MONOCHROME_LOGOS,
  resolveModelLogo,
} from '../apps/web/src/components/ModelLogo.tsx';

const logosDir = resolve(process.cwd(), 'apps/web/public/logos');
const models = ModelsDatasetSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'data/models.json'), 'utf-8'))
);

describe('model logo coverage and dark-mode contrast', () => {
  it('resolves every model in data/models.json to an existing SVG asset', () => {
    for (const model of models) {
      const { logo } = resolveModelLogo(model);
      assert.ok(logo, `model ${model.id} (${model.provider}) must resolve a logo name`);
      const svgPath = resolve(logosDir, `${logo}.svg`);
      assert.ok(existsSync(svgPath), `missing SVG asset ${svgPath} for model ${model.id}`);
    }
  });

  it('registers every currentColor SVG in MONOCHROME_LOGOS for dark-mode inversion', () => {
    const referenced = new Set<string>();
    for (const model of models) {
      const { logo } = resolveModelLogo(model);
      if (logo) referenced.add(logo);
    }

    for (const logo of referenced) {
      const svg = readFileSync(resolve(logosDir, `${logo}.svg`), 'utf-8');
      if (svg.includes('currentColor')) {
        assert.ok(
          MONOCHROME_LOGOS.has(logo),
          `logo "${logo}.svg" uses currentColor and must be listed in MONOCHROME_LOGOS`
        );
      }
    }
  });
});
