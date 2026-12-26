declare module 'subset-font' {
  export interface SubsetFontVariationAxis {
    min?: number;
    max?: number;
    default?: number;
  }

  export interface SubsetFontOptions {
    targetFormat?: 'sfnt' | 'truetype' | 'woff' | 'woff2';
    preserveNameIds?: number[];
    variationAxes?: Record<string, number | SubsetFontVariationAxis>;
    noLayoutClosure?: boolean;
    noHinting?: boolean;
  }

  export default function subsetFont(
    buffer: Buffer,
    text: string,
    options?: SubsetFontOptions
  ): Promise<Buffer>;
}

declare module 'fontverter' {
  export function convert(
    buffer: Buffer,
    toFormat: 'sfnt' | 'truetype' | 'woff' | 'woff2',
    fromFormat?: string
  ): Promise<Buffer>;
}
