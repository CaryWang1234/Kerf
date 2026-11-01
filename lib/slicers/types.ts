export interface SlicerProfile {
  name: string;
  path: string;
  source: "user" | "downloaded" | "system" | "install";
  family: string;
  nozzle: string;
  bedMm?: [number, number] | null;
  bedMmMin?: number | null;
  defaultProcess?: string;
  defaultFilaments?: string[];
}

export interface SlicerEngine {
  id: string;
  label: string;
  executable: string;
  envConfigured: boolean;
  machines: SlicerProfile[];
}

export type OverrideKind = "number" | "bool" | "enum";

/** 覆盖参数规格：由 server/slicers/params.py 的封闭清单下发（CLAUDE.md §6.6），界面按它渲染控件 */
export interface OverrideSpec {
  key: string;
  label: string;
  kind: OverrideKind;
  min: number | null;
  max: number | null;
  step: number | null;
  integer: boolean;
  unit: string;
  options: string[];
  optionLabels: Record<string, string>;
  primary: boolean;
  /** 该引擎的 ini 键是否已在本机核实；false 时控件禁用 */
  applies: boolean;
  /** 校验失败文案，数字只存在于服务端那张表里 */
  rangeText: string;
}

/** 逻辑参数名 → 值；键集合由 overrideSpecs 决定，所以这里不写死一份字段清单 */
export type SlicerOverrides = Record<string, string | number | boolean | null>;

export interface SlicerSettings {
  engine: string | null;
  engineLabel: string;
  executable: string;
  ready: boolean;
  hint: string;
  machine: SlicerProfile | null;
  process: SlicerProfile | null;
  filament: SlicerProfile | null;
  overrides: SlicerOverrides;
  overrideSpecs: OverrideSpec[];
  bedMm: [number, number] | null;
  bedMmMin: number | null;
  machines: SlicerProfile[];
  processOptions: SlicerProfile[];
  filamentOptions: SlicerProfile[];
}

export interface SlicerCatalog {
  ok: boolean;
  engines: SlicerEngine[];
  settings: SlicerSettings;
}

export interface SlicerSettingsUpdate {
  engine?: string;
  machine?: string;
  process?: string;
  filament?: string;
  overrides?: Partial<SlicerOverrides>;
}

export interface SlicerSettingsResult {
  ok: boolean;
  settings?: SlicerSettings;
  engines?: SlicerEngine[];
  error?: string;
}
