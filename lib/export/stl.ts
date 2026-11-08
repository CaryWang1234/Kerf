import type { Assembly, Mat4 } from "../ir/types";

/**
 * 把当前装配导出为二进制 STL（mm）。
 *
 * 每个 instance 导出一次（应用其 transform），qty 只用于打印份数、不重复几何。
 * 编辑（缩放/垫底/旋转/修复）已烘进 canonicalMesh，导出即所见。
 */
export function encodeAssemblyStl(assembly: Assembly): Uint8Array {
  const partById = new Map(assembly.parts.map((part) => [part.id, part]));
  const meshes: { positions: Float32Array; indices: Uint32Array }[] = [];
  let triangleCount = 0;

  for (const instance of assembly.instances) {
    const part = partById.get(instance.partId);
    if (!part) continue;
    const source = part.canonicalMesh.positions;
    const positions = new Float32Array(source.length);
    const m: Mat4 = instance.transform;
    for (let i = 0; i < source.length; i += 3) {
      const x = source[i];
      const y = source[i + 1];
      const z = source[i + 2];
      positions[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      positions[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      positions[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    meshes.push({ positions, indices: part.canonicalMesh.indices });
    triangleCount += part.canonicalMesh.indices.length / 3;
  }

  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode("KERF binary STL (mm)");
  new Uint8Array(buffer, 0, 80).set(header.subarray(0, 80));
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  for (const mesh of meshes) {
    const { positions, indices } = mesh;
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3;
      const b = indices[t + 1] * 3;
      const c = indices[t + 2] * 3;
      const ax = positions[a];
      const ay = positions[a + 1];
      const az = positions[a + 2];
      const bx = positions[b];
      const by = positions[b + 1];
      const bz = positions[b + 2];
      const cx = positions[c];
      const cy = positions[c + 1];
      const cz = positions[c + 2];
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const length = Math.hypot(nx, ny, nz);
      if (length > 0) {
        nx /= length;
        ny /= length;
        nz /= length;
      }
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);
      view.setFloat32(offset + 12, ax, true);
      view.setFloat32(offset + 16, ay, true);
      view.setFloat32(offset + 20, az, true);
      view.setFloat32(offset + 24, bx, true);
      view.setFloat32(offset + 28, by, true);
      view.setFloat32(offset + 32, bz, true);
      view.setFloat32(offset + 36, cx, true);
      view.setFloat32(offset + 40, cy, true);
      view.setFloat32(offset + 44, cz, true);
      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }
  return new Uint8Array(buffer);
}

/** 浏览器侧触发下载；仅在用户点击时调用 */
export function downloadAssemblyStl(assembly: Assembly): void {
  const bytes = encodeAssemblyStl(assembly);
  const blob = new Blob([bytes as BlobPart], { type: "model/stl" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${assembly.name || "kerf"}.stl`;
  anchor.click();
  URL.revokeObjectURL(url);
}