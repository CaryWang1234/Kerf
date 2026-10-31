import { SIDECAR_BASE_URL } from "@/lib/sidecar/client";
import type { SlicerCatalog, SlicerSettingsResult, SlicerSettingsUpdate } from "./types";

export async function getSlicers(): Promise<SlicerCatalog> {
  const response = await fetch(`${SIDECAR_BASE_URL}/api/slicers`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`sidecar HTTP ${response.status}`);
  }
  return (await response.json()) as SlicerCatalog;
}

export async function updateSlicerSettings(
  patch: SlicerSettingsUpdate,
): Promise<SlicerSettingsResult> {
  const response = await fetch(`${SIDECAR_BASE_URL}/api/slicers/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    throw new Error(`sidecar HTTP ${response.status}`);
  }
  return (await response.json()) as SlicerSettingsResult;
}
