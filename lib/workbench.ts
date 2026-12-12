import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AiUiState } from "./ai/types";
import type { Assembly } from "./ir/types";
import { encodeProjectData, decodeProjectRecord, type ProjectRecord } from "./project/codec";
import { getLastProject, getProject, saveProject, saveProjectBeacon } from "./sidecar/client";
import type {
  WorkbenchBom,
  WorkbenchJob,
  WorkbenchOrigin,
  WorkbenchScad,
} from "./workbench/types";

export type { WorkbenchBom, WorkbenchJob, WorkbenchOrigin, WorkbenchScad } from "./workbench/types";

export const DEFAULT_PROJECT_NAME = "未命名项目";
export type WorkbenchSaveState = "idle" | "saving" | "saved" | "error";

export interface WorkbenchProject {
  id: string;
  name: string;
  updatedAt: string | null;
}

export interface WorkbenchSnapshot {
  /** 上次项目读完之前，页面不许决定「没东西」还是「有东西」 */
  hydrated: boolean;
  project: WorkbenchProject | null;
  saveState: WorkbenchSaveState;
  assembly: Assembly | null;
  origin: WorkbenchOrigin | null;
  scad: WorkbenchScad | null;
  bom: WorkbenchBom | null;
  job: WorkbenchJob | null;
  /** 当前页面自己的状态（阶段、切片、打印机…），供 AI 快照读取 */
  ui: AiUiState | null;
}

const SERVER_SNAPSHOT: WorkbenchSnapshot = {
  hydrated: false,
  project: null,
  saveState: "idle",
  assembly: null,
  origin: null,
  scad: null,
  bom: null,
  job: null,
  ui: null,
};
let snapshot: WorkbenchSnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getWorkbench(): WorkbenchSnapshot {
  return snapshot;
}

/* ------------------------------------------------------------------ */
/* 自动保存                                                            */
/* ------------------------------------------------------------------ */

const SAVE_DELAY_MS = 700;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saving = false;
let dirty = false;

function scheduleSave(): void {
  if (!snapshot.hydrated || !snapshot.project) return;
  dirty = true;
  if (saveTimer) clearTimeout(saveTimer);
  if (snapshot.saveState !== "saving") {
    snapshot = { ...snapshot, saveState: "saving" };
    emit();
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushSave();
  }, SAVE_DELAY_MS);
}

async function flushSave(): Promise<boolean> {
  const project = snapshot.project;
  if (!project || !snapshot.hydrated) return false;
  if (saving) {
    dirty = true;
    return false;
  }
  saving = true;
  dirty = false;
  const savedId = project.id;
  let saved = false;
  try {
    const current = snapshot;
    const data = encodeProjectData(current);
    const entry = await saveProject({
      id: savedId,
      name: current.project?.name ?? project.name,
      origin: current.origin,
      data,
    });
    // 保存期间可能已经切到别的项目：结果只能回写到它自己那一份，不许改名新项目
    snapshot = {
      ...snapshot,
      saveState: "saved",
      project:
        snapshot.project?.id === savedId
          ? { ...snapshot.project, updatedAt: entry.updatedAt }
          : snapshot.project,
    };
    saved = true;
  } catch {
    snapshot = { ...snapshot, saveState: "error" };
    dirty = true;
  } finally {
    saving = false;
    emit();
  }
  if (saved && dirty) {
    dirty = false;
    void flushSave();
  }
  return saved;
}

/**
 * 换项目前停掉本页的自动保存，并等在途保存写完。
 * 不等的话，旧项目的延迟保存会晚一步落盘，把「上次项目」指针抢回旧项目。
 */
export async function pauseWorkbenchSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  while (saving) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  dirty = false;
}

/** 离开页面时把还没写的改动落盘（beacon 优先；没改动就不写） */
export function flushWorkbenchSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const project = snapshot.project;
  if (!project || !dirty) return;
  try {
    if (
      saveProjectBeacon({
        id: project.id,
        name: project.name,
        origin: snapshot.origin,
        data: encodeProjectData(snapshot),
      })
    ) {
      dirty = false;
      return;
    }
  } catch {
    // 编码失败就落到下面的 fetch 路径报错
  }
  void flushSave();
}

/* ------------------------------------------------------------------ */
/* 项目                                                                */
/* ------------------------------------------------------------------ */

export function projectNameFromFile(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const name = base.replace(/\.[^.]+$/, "").trim();
  return (name || DEFAULT_PROJECT_NAME).slice(0, 60);
}

function applyRecord(record: ProjectRecord): void {
  const data = decodeProjectRecord(record);
  undoStack = [];
  snapshot = {
    ...snapshot,
    hydrated: true,
    project: { id: record.id, name: record.name, updatedAt: record.updatedAt },
    assembly: data.assembly,
    origin: data.origin,
    scad: data.scad,
    bom: data.bom,
    job: data.job,
    saveState: "saved",
  };
  emit();
}

let hydratePromise: Promise<void> | null = null;

/**
 * 启动时读上次项目；没有就开一个空项目。幂等，DevShell 挂载时调用即可。
 * 用户如果在请求返回前已经新建了项目，不用旧项目覆盖。
 */
export function hydrateWorkbench(): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const record = await getLastProject();
      if (!snapshot.project) {
        const touched = Boolean(
          snapshot.assembly || snapshot.scad || snapshot.bom || snapshot.job,
        );
        if (touched) {
          // 用户在读旧项目期间已经动手：现有内容包进新项目，不能被上次项目覆盖
          snapshot = {
            ...snapshot,
            hydrated: true,
            project: {
              id: crypto.randomUUID(),
              name: snapshot.assembly
                ? projectNameFromFile(snapshot.assembly.name)
                : DEFAULT_PROJECT_NAME,
              updatedAt: null,
            },
          };
          scheduleSave();
        } else if (record) applyRecord(record);
        else createWorkbenchProject();
      }
    } catch {
      snapshot = { ...snapshot, hydrated: true, saveState: "error" };
      emit();
    } finally {
      if (!snapshot.hydrated) {
        snapshot = { ...snapshot, hydrated: true };
        emit();
      }
    }
  })();
  return hydratePromise;
}

export function createWorkbenchProject(name = DEFAULT_PROJECT_NAME): string {
  const id = crypto.randomUUID();
  undoStack = [];
  snapshot = {
    ...snapshot,
    hydrated: true,
    project: { id, name, updatedAt: null },
    saveState: "idle",
    assembly: null,
    origin: null,
    scad: null,
    bom: null,
    job: null,
  };
  emit();
  scheduleSave();
  return id;
}

/**
 * 换项目只改服务端，页面随后整页加载。
 * 在页面上换装配会就地卸载 3D 视口，React 19 + R3F 在 commitDeletion 里
 * 会抛 removeChild；整页加载还顺便验证了落盘结果。
 */
export async function activateWorkbenchProject(id: string): Promise<void> {
  const record = await getProject(id);
  await saveProject({
    id: record.id,
    name: record.name,
    origin: record.origin,
    data: record.data,
  });
}

export async function createEmptyWorkbenchProject(name = DEFAULT_PROJECT_NAME): Promise<void> {
  await saveProject({
    id: crypto.randomUUID(),
    name,
    origin: null,
    data: { assembly: null, origin: null, scad: null, bom: null, job: null },
  });
}

export async function duplicateWorkbenchProject(): Promise<string> {
  const project = snapshot.project;
  if (!project) throw new Error("当前没有可复制的项目");
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  while (saving) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (dirty) {
    await flushSave();
    while (saving) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  if (dirty || snapshot.saveState === "error") {
    throw new Error("当前项目保存失败，请恢复 sidecar 后重试");
  }
  const current = snapshot;
  const id = crypto.randomUUID();
  const suffix = " 副本";
  const name = `${project.name.slice(0, 80 - suffix.length).trim()}${suffix}`;
  await saveProject({
    id,
    name,
    origin: current.origin,
    data: encodeProjectData(current),
  });
  return id;
}

export function renameWorkbenchProject(name: string): void {
  if (!snapshot.project) return;
  const next = name.trim().slice(0, 80) || DEFAULT_PROJECT_NAME;
  if (next === snapshot.project.name) return;
  snapshot = { ...snapshot, project: { ...snapshot.project, name: next } };
  scheduleSave();
  emit();
}

/* ------------------------------------------------------------------ */
/* 工作台数据                                                          */
/* ------------------------------------------------------------------ */

export function setWorkbenchAssembly(
  assembly: Assembly | null,
  origin: WorkbenchOrigin | null = null,
): void {
  // 整份替换（导入/渲染/换项目）不属于可撤销的几何编辑，清空撤销栈
  undoStack = [];
  commitAssembly(assembly, origin);
}

/* 撤销栈：只记录用户明示的几何编辑（缩放/垫底/旋转/修复），不记录导入与渲染 */
let undoStack: Assembly[] = [];
const UNDO_LIMIT = 20;

export function getUndoDepth(): number {
  return undoStack.length;
}

function commitAssembly(assembly: Assembly | null, origin: WorkbenchOrigin | null): void {
  const project = snapshot.project;
  const autoName =
    project && assembly && project.name === DEFAULT_PROJECT_NAME
      ? { ...project, name: projectNameFromFile(assembly.name) }
      : project;
  snapshot = {
    ...snapshot,
    assembly,
    origin: assembly ? origin : null,
    project: autoName,
  };
  scheduleSave();
  emit();
}

/** 几何编辑入口：先压入旧装配再替换，供撤销回退 */
export function applyWorkbenchEdit(
  next: Assembly,
  origin: WorkbenchOrigin | null = null,
): void {
  if (snapshot.assembly) {
    undoStack.push(snapshot.assembly);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  }
  commitAssembly(next, origin ?? snapshot.origin);
}

export function undoWorkbenchEdit(): boolean {
  const previous = undoStack.pop();
  if (!previous) return false;
  commitAssembly(previous, snapshot.origin);
  return true;
}

export function setWorkbenchScad(scad: WorkbenchScad | null): void {
  snapshot = { ...snapshot, scad };
  scheduleSave();
  emit();
}

export function setWorkbenchBom(bom: WorkbenchBom | null): void {
  snapshot = { ...snapshot, bom };
  scheduleSave();
  emit();
}

export function setWorkbenchJob(job: WorkbenchJob | null): void {
  snapshot = { ...snapshot, job };
  scheduleSave();
  emit();
}

/**
 * 判断「这份排盘/切片还算不算当前零件」的指纹。
 * 不用 Assembly.id：缩放与垫底是展开装配、保留 id 的，只看 id 会把旧结果当成新的。
 */
export function assemblyFingerprint(assembly: Assembly): string {
  const parts = assembly.parts
    .map((part) => {
      const { minMm, maxMm } = part.canonicalMesh.boundsMm;
      const box = [...minMm, ...maxMm].map((value) => value.toFixed(3)).join(",");
      return `${part.name}@${part.canonicalMesh.triangleCount}:${box}`;
    })
    .join("|");
  const copies = assembly.instances.map((instance) => instance.qty).join(",");
  return `${parts}#${copies}`;
}

/** 整页替换式写入：每个页面自己拥有 ui 快照，避免带着上一页的切片状态。 */
export function setWorkbenchUi(ui: AiUiState | null): void {
  snapshot = { ...snapshot, ui };
  emit();
}

/** 页面在挂载期间发布自己的状态；卸载即清空。 */
export function useWorkbenchUi(ui: AiUiState): void {
  const latest = useRef(ui);
  latest.current = ui;
  const key = JSON.stringify(ui);
  useEffect(() => {
    setWorkbenchUi(latest.current);
    return () => setWorkbenchUi(null);
  }, [key]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWorkbench(): WorkbenchSnapshot {
  return useSyncExternalStore(subscribe, getWorkbench, () => SERVER_SNAPSHOT);
}

export const ORIGIN_LABELS: Record<WorkbenchOrigin, string> = {
  import: "导入",
  model: "建模",
  demo: "示例",
};
