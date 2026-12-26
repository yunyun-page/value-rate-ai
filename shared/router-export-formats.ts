export type RouterExportFormat = 'valuerate' | 'litellm' | 'openrouter' | 'portkey';

export interface RouterExportFormatMeta {
  id: RouterExportFormat;
  label: string;
  shortLabel: string;
  extension: 'json' | 'yaml';
  mimeType: string;
}

export const ROUTER_EXPORT_FORMATS: readonly RouterExportFormatMeta[] = [
  {
    id: 'valuerate',
    label: 'ValueRate JSON',
    shortLabel: 'ValueRate',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
  {
    id: 'litellm',
    label: 'LiteLLM YAML',
    shortLabel: 'LiteLLM',
    extension: 'yaml',
    mimeType: 'application/yaml;charset=utf-8',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter JSON',
    shortLabel: 'OpenRouter',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
  {
    id: 'portkey',
    label: 'Portkey JSON',
    shortLabel: 'Portkey',
    extension: 'json',
    mimeType: 'application/json;charset=utf-8',
  },
] as const;
