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

export interface SlicerOverrides {
  layerHeightMm: number | null;
  infillPct: number | null;
  support: boolean | null;
}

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
