import type { PrintabilityReport } from "@/lib/ir/types";
import type { SidecarReport } from "./types";

export function reportToPrintability(report: SidecarReport): PrintabilityReport {
  const passed = report.manifold && report.minWallMm !== null && report.minWallMm >= 0.8;
  return {
    status: passed ? "passed" : "failed",
    manifold: report.manifold,
    minWallMm: report.minWallMm,
    inspectedAt: new Date(),
    issues: report.issues,
  };
}
