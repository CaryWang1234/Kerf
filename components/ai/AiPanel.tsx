"use client";

import { useEffect, useRef, useState } from "react";
import CapabilityBoundary from "@/components/ai/CapabilityBoundary";
import RichText from "@/components/ai/RichText";
import ToolCallCard from "@/components/ai/ToolCallCard";
import {
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconCube,
  IconPaperclip,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSliders,
  IconStop,
  IconTasks,
} from "@/components/shell/icons";
import {
  AiError,
  cancelAiChat,
  createAiSession,
  decideAiApproval,
  getAiModels,
  getAiSession,
  getAiSettings,
  listAiSessions,
  patchAiSession,
  streamAiChat,
  testAiModel,
  updateAiSettings,
  updateAiContext,
  updateAiWorkspace,
} from "@/lib/ai/client";
import { buildWorkbenchContext, contextFingerprint } from "@/lib/ai/context";
import { consumeAiPrompt, useAiHandoff } from "@/lib/ai/handoff";
import type {
  AiMessage,
  AiModel,
  AiModelTest,
  AiProvider,
  AiSessionData,
  AiSessionSummary,
  AiTodo,
  AiToolCall,
  AiWorkspace,
} from "@/lib/ai/types";
import { useWorkbench } from "@/lib/workbench";

interface StreamState {
  text: string;
  reasoning: string;
  tools: AiToolCall[];
}

interface ProviderDraft {
  id?: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasKey: boolean;
  clearKey: boolean;
}

const PROVIDER_TEMPLATES: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { label: "自定义", baseUrl: "", model: "" },
];

function draftsOf(providers: AiProvider[]): ProviderDraft[] {
  return providers.map((provider) => ({
    id: provider.id,
    label: provider.label,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: "",
    hasKey: provider.hasKey,
    clearKey: false,
  }));
}

const EMPTY_STREAM: StreamState = { text: "", reasoning: "", tools: [] };
const SUGGESTIONS = [
  "检查这个模型能不能打印",
  "把最小壁厚改到 3 mm",
  "排 8 件到热床",
  "解释一下当前模型的参数",
];
// 任务模式的入口示例：每条都要跑完闭环，最后一律停在「等你确认」
const TASK_SUGGESTIONS = [
  "修掉所有可打印性问题，排盘后切片，发送打印前停下",
  "把当前模型走完闭环：检查、修问题、排盘、切片",
  "按现在的装配排 8 件并切片，列出产物",
  "检查能不能打印，缺的标准件查尺寸后列进 BOM",
];

function messageOf(error: unknown): string {
  if (error instanceof AiError) {
    return error.hint ? `${error.message}（${error.hint}）` : error.message;
  }
  return error instanceof Error ? error.message : "AI 请求失败";
}

function todoGlyph(status: AiTodo["status"]): string {
  if (status === "done") return "✓";
  if (status === "in_progress") return "▸";
  if (status === "blocked") return "!";
  return "·";
}

function relativeTime(seconds: number): string {
  const diff = Math.max(0, Date.now() / 1000 - seconds);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  const date = new Date(seconds * 1000);
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, "0")}`;
}

function Reasoning({ text, active, open }: { text: string; active: boolean; open: boolean }) {
  if (!text.trim()) return null;
  return (
    <details
      open={open}
      className="rounded-kerf-md border border-kerf-line bg-kerf-card px-3 py-2 text-[11px] text-kerf-muted"
    >
      <summary className="cursor-pointer select-none">
        思考过程 · {text.length} 字{active ? " · 进行中" : ""}
      </summary>
      <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words leading-5">
        {text}
      </p>
    </details>
  );
}

function AssistantBlock({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-kerf-sm border border-kerf-line bg-kerf-card text-kerf-muted">
        <IconCube className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </div>
  );
}

function EmptyState({ onPick, taskMode }: { onPick: (text: string) => void; taskMode: boolean }) {
  const suggestions = taskMode ? TASK_SUGGESTIONS : SUGGESTIONS;
  return (
    <div className="mx-auto w-full max-w-[520px] text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-kerf-xl border border-kerf-line bg-kerf-card text-kerf-muted">
        <IconCube className="h-5 w-5" />
      </span>
      <p className="mt-5 text-[26px] font-semibold leading-tight tracking-tight text-kerf-fg">
        {taskMode ? "这次要跑完哪件事？" : "我们要构建什么？"}
      </p>
      <p className="mx-auto mt-2 max-w-[420px] text-[12.5px] leading-6 text-kerf-muted">
        {taskMode
          ? "任务模式：KERF AI 先列计划，再按检查→排盘→切片的顺序逐步执行，发送打印前停下等你确认。"
          : "KERF AI 会先读取当前工作区，再改源码、渲染模型、排盘或检查可打印性。"}
      </p>
      <div className="mt-6 grid grid-cols-1 gap-2 text-left sm:grid-cols-2">
        {suggestions.map((suggestion, index) => (
          <button
            key={suggestion}
            type="button"
            onClick={() => onPick(suggestion)}
            className="group flex items-center gap-2.5 rounded-kerf-lg border border-kerf-line bg-kerf-card px-3.5 py-3 text-left text-[12px] text-kerf-muted transition hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg"
          >
            <span className="kerf-mono text-[9px] text-kerf-faint">
              {String(index + 1).padStart(2, "0")}
            </span>
            <span className="min-w-0 flex-1 truncate">{suggestion}</span>
            <span className="text-[11px] text-kerf-faint transition group-hover:text-kerf-fg">›</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function AiPanel({ onClose }: { onClose: () => void }) {
  const workbench = useWorkbench();
  const handoff = useAiHandoff();
  const [models, setModels] = useState<AiModel[]>([]);
  const [modelId, setModelId] = useState("");
  const [approvalMode, setApprovalMode] = useState<"auto" | "manual">("auto");
  const [sessions, setSessions] = useState<AiSessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState("");
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [todos, setTodos] = useState<AiTodo[]>([]);
  const [workspace, setWorkspace] = useState<AiWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [booting, setBooting] = useState(false);
  const [running, setRunning] = useState(false);
  const [stream, setStream] = useState<StreamState>(EMPTY_STREAM);
  const [showReasoning, setShowReasoning] = useState(true);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [taskMode, setTaskMode] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [savedProviders, setSavedProviders] = useState<AiProvider[]>([]);
  const [providerDrafts, setProviderDrafts] = useState<ProviderDraft[]>([]);
  const [providerTests, setProviderTests] = useState<Record<string, AiModelTest>>({});
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [savingProviders, setSavingProviders] = useState(false);
  const [managerError, setManagerError] = useState<string | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  const streamRef = useRef<StreamState>(EMPTY_STREAM);
  const flushTimer = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bootedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function setStreamNow(next: StreamState) {
    streamRef.current = next;
    setStream(next);
  }

  function pushStream(update: (previous: StreamState) => StreamState) {
    streamRef.current = update(streamRef.current);
    if (flushTimer.current !== null) return;
    flushTimer.current = window.setTimeout(() => {
      flushTimer.current = null;
      const snapshot = streamRef.current;
      setStream({ ...snapshot, tools: [...snapshot.tools] });
    }, 60);
  }

  function flushStream() {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const snapshot = streamRef.current;
    setStream({ ...snapshot, tools: [...snapshot.tools] });
  }

  function applySession(data: AiSessionData) {
    sessionIdRef.current = data.session.id;
    setSessionId(data.session.id);
    setSessionTitle(data.session.title);
    setMessages(data.messages);
    setTodos(data.todos);
    setWorkspace(data.workspace);
    setApprovalMode(data.session.approvalMode);
    if (data.session.model) setModelId(data.session.model);
    setError(null);
  }

  async function refreshSessions() {
    try {
      const list = await listAiSessions();
      setSessions(list);
      const current = list.find((item) => item.id === sessionIdRef.current);
      if (current) setSessionTitle(current.title);
    } catch {
      // 会话列表刷新失败不影响当前对话
    }
  }

  async function bootstrap() {
    if (running) return;
    setLoading(true);
    setError(null);
    try {
      const [modelList, settings, recent] = await Promise.all([
        getAiModels(),
        getAiSettings(),
        listAiSessions(),
      ]);
      setModels(modelList);
      const preferred =
        (settings.model && modelList.some((item) => item.id === settings.model)
          ? settings.model
          : modelList.find((item) => item.available)?.id) ?? "";
      setModelId(preferred);
      if (modelList.length === 0) {
        setNotice("未发现可用模型：启动 Ollama，或在 sidecar 设置里配置 OpenAI 兼容端点。");
      }
      setApprovalMode(settings.approvalMode);
      setSavedProviders(settings.providers ?? []);
      setSessions(recent);
      if (recent.length > 0) {
        applySession(await getAiSession(recent[0].id));
      } else {
        const data = await createAiSession();
        applySession(data);
        setSessions([data.session]);
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }

  async function loadSession(id: string) {
    if (running || booting) return;
    if (id === sessionIdRef.current) return;
    setBooting(true);
    setNotice(null);
    try {
      const data = await getAiSession(id);
      applySession(data);
      setStreamNow(EMPTY_STREAM);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBooting(false);
    }
  }

  async function newSession() {
    if (running || booting) return;
    setBooting(true);
    setNotice(null);
    try {
      const data = await createAiSession();
      applySession(data);
      setSessions((previous) => [data.session, ...previous.filter((item) => item.id !== data.session.id)]);
      setStreamNow(EMPTY_STREAM);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBooting(false);
    }
  }

  async function reloadModels() {
    try {
      const list = await getAiModels();
      setModels(list);
      if (!modelId) {
        setModelId(list.find((item) => item.available)?.id ?? "");
      } else if (!list.some((item) => item.id === modelId)) {
        const fallback = list.find((item) => item.available)?.id ?? "";
        setModelId(fallback);
        void updateAiSettings({ model: fallback }).catch(() => undefined);
        const id = sessionIdRef.current;
        if (id) void patchAiSession(id, { model: fallback }).catch(() => undefined);
      }
      if (list.length === 0) {
        setNotice("仍未发现可用模型：启动 Ollama 后刷新，或配置 OpenAI 兼容端点。");
      }
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  function openModelManager() {
    setProviderDrafts(draftsOf(savedProviders));
    setProviderTests({});
    setManagerError(null);
    setManagerOpen(true);
    // 与服务器对账：保存后重开时本地状态偶发为空，以 settings 为准回填
    void getAiSettings()
      .then((settings) => {
        setSavedProviders(settings.providers ?? []);
        setProviderDrafts((previous) =>
          previous.length === 0 ? draftsOf(settings.providers ?? []) : previous,
        );
      })
      .catch(() => undefined);
  }

  async function saveProviders() {
    if (savingProviders) return;
    setSavingProviders(true);
    setManagerError(null);
    try {
      const settings = await updateAiSettings({
        providers: providerDrafts.map((draft) => ({
          id: draft.id,
          label: draft.label,
          baseUrl: draft.baseUrl,
          model: draft.model,
          ...(draft.clearKey
            ? { apiKey: "" }
            : draft.apiKey.trim()
              ? { apiKey: draft.apiKey.trim() }
              : {}),
        })),
      });
      setSavedProviders(settings.providers ?? []);
      setProviderDrafts(draftsOf(settings.providers ?? []));
      await reloadModels();
      setManagerOpen(false);
      setNotice(
        settings.providers.length > 0
          ? `已保存 ${settings.providers.length} 个自定义端点。`
          : "已清空自定义端点。",
      );
    } catch (cause) {
      setManagerError(messageOf(cause));
    } finally {
      setSavingProviders(false);
    }
  }

  async function testProvider(draft: ProviderDraft) {
    if (!draft.id) {
      return;
    }
    setTestingProvider(draft.id);
    try {
      const result = await testAiModel(`provider:${draft.id}`);
      setProviderTests((previous) => ({ ...previous, [draft.id as string]: result }));
    } catch (cause) {
      setProviderTests((previous) => ({
        ...previous,
        [draft.id as string]: { ok: false, message: messageOf(cause) },
      }));
    } finally {
      setTestingProvider(null);
    }
  }

  function chooseModel(next: string) {
    setModelId(next);
    void updateAiSettings({ model: next }).catch(() => undefined);
    const id = sessionIdRef.current;
    if (id) void patchAiSession(id, { model: next }).catch(() => undefined);
  }

  function toggleApproval() {
    const next = approvalMode === "auto" ? "manual" : "auto";
    setApprovalMode(next);
    void updateAiSettings({ approvalMode: next }).catch(() => undefined);
    const id = sessionIdRef.current;
    if (id) void patchAiSession(id, { approvalMode: next }).catch(() => undefined);
  }

  /** 任务模式会跑完整闭环，sidecar 里强制逐步确认；界面同步拨到手动，避免显示与实际不符。 */
  function toggleTaskMode() {
    const next = !taskMode;
    setTaskMode(next);
    if (!next || approvalMode === "manual") return;
    setApprovalMode("manual");
    void updateAiSettings({ approvalMode: "manual" }).catch(() => undefined);
    const id = sessionIdRef.current;
    if (id) void patchAiSession(id, { approvalMode: "manual" }).catch(() => undefined);
  }

  async function stop() {
    abortRef.current?.abort();
    const id = sessionIdRef.current;
    if (id) await cancelAiChat(id).catch(() => undefined);
    setNotice("已停止本次生成。");
  }

  async function decide(call: AiToolCall, decision: "approve" | "deny") {
    try {
      await decideAiApproval(call.id, decision);
      pushStream((previous) => ({
        ...previous,
        tools: previous.tools.map((item) =>
          item.id === call.id
            ? { ...item, status: decision === "approve" ? "running" : "denied" }
            : item,
        ),
      }));
      flushStream();
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  async function syncCurrent() {
    const scad = workbench.scad;
    if (!scad || !sessionIdRef.current || syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const result = await updateAiWorkspace(sessionIdRef.current, {
        source: scad.source,
        values: scad.values,
        modelName: scad.modelName,
        render: true,
      });
      setWorkspace(result.workspace);
      setNotice(result.ok ? "已把当前模型同步给 AI。" : "已同步，但 sidecar 渲染失败。");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSyncing(false);
    }
  }

  /**
   * 工作台快照自动上报：页面状态一变就推给会话，模型下一轮看得见用户此刻的界面。
   * 指纹去重避免同一状态反复写库；失败清空指纹，下一轮自然重试。
   */
  const contextFingerprintRef = useRef("");

  function pushContext(sessionIdOverride?: string): Promise<void> {
    const id = sessionIdOverride ?? sessionIdRef.current;
    if (!id) return Promise.resolve();
    const context = buildWorkbenchContext(workbench);
    const fingerprint = contextFingerprint(context);
    if (fingerprint === contextFingerprintRef.current) return Promise.resolve();
    contextFingerprintRef.current = fingerprint;
    return updateAiContext(id, context)
      .then(() => undefined)
      .catch(() => {
        contextFingerprintRef.current = "";
      });
  }

  useEffect(() => {
    const timer = window.setTimeout(pushContext, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workbench, sessionId]);

  async function send() {
    const text = input.trim();
    if (!text || running) return;
    if (!modelId) {
      setError("还没有可用的模型。启动 Ollama 或在 sidecar 设置里配置端点后重试。");
      return;
    }

    let activeId = sessionIdRef.current;
    let delivered = false;
    setInput("");
    setError(null);
    setNotice(null);
    setShowReasoning(true);

    try {
      if (!activeId) {
        const created = await createAiSession();
        applySession(created);
        setApprovalMode(approvalMode);
        setSessions((previous) => [created.session, ...previous]);
        activeId = created.session.id;
      }

      // 发送前确保快照是最新的：首条消息也要带上用户此刻的页面状态
      await pushContext(activeId);

      // 「让 AI 修复/诊断」这类入口依赖源码：会话里的代码不是当前这份就先补一次同步（不触发渲染）
      const scad = workbench.scad;
      if (scad && workspace?.source !== scad.source) {
        const synced = await updateAiWorkspace(activeId, {
          source: scad.source,
          values: scad.values,
          modelName: scad.modelName,
          render: false,
        }).catch(() => null);
        if (synced?.workspace) setWorkspace(synced.workspace);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setStreamNow(EMPTY_STREAM);

      for await (const event of streamAiChat(
        activeId,
        { message: text, model: modelId || undefined, approvalMode, taskMode },
        controller.signal,
      )) {
        switch (event.type) {
          case "message.created": {
            const message = event.message as AiMessage;
            if (message.role === "user") {
              delivered = true;
              setMessages((previous) => [...previous, message]);
            }
            break;
          }
          case "message.delta": {
            const delta = typeof event.delta === "string" ? event.delta : "";
            const reasoning = typeof event.reasoning === "string" ? event.reasoning : "";
            if (delta || reasoning) {
              pushStream((previous) => ({
                ...previous,
                text: previous.text + delta,
                reasoning: previous.reasoning + reasoning,
              }));
            }
            break;
          }
          case "tool.started":
          case "tool.pending":
          case "tool.finished": {
            const call = event.call as AiToolCall;
            pushStream((previous) => {
              const tools = [...previous.tools];
              const index = tools.findIndex((item) => item.id === call.id || item.toolCallId === call.toolCallId);
              if (index >= 0) tools[index] = call;
              else tools.push(call);
              return { ...previous, tools };
            });
            flushStream();
            break;
          }
          case "workspace.updated": {
            setWorkspace(event.workspace as AiWorkspace);
            break;
          }
          case "todo.updated": {
            setTodos((event.todos as AiTodo[]) ?? []);
            break;
          }
          case "message.completed": {
            const message = event.message as AiMessage;
            setMessages((previous) => [...previous, message]);
            if (event.todos) setTodos(event.todos as AiTodo[]);
            if (event.workspace) setWorkspace(event.workspace as AiWorkspace);
            setStreamNow(EMPTY_STREAM);
            setShowReasoning(false);
            void refreshSessions();
            break;
          }
          case "error": {
            const message = typeof event.message === "string" ? event.message : "AI 执行失败";
            const hint = typeof event.hint === "string" ? event.hint : "";
            setError(hint ? `${message}（${hint}）` : message);
            break;
          }
          case "notice": {
            setNotice(typeof event.message === "string" ? event.message : "");
            break;
          }
          default:
            break;
        }
      }
    } catch (cause) {
      if (abortRef.current?.signal.aborted) {
        setNotice("已停止本次生成。");
      } else {
        setError(messageOf(cause));
        if (!delivered) setInput(text);
      }
    } finally {
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      setRunning(false);
      abortRef.current = null;
      setShowReasoning(false);
    }
  }

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void bootstrap();
    return () => {
      abortRef.current?.abort();
      const id = sessionIdRef.current;
      if (id) void cancelAiChat(id).catch(() => undefined);
      if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) {
        if (managerOpen) {
          setManagerOpen(false);
          return;
        }
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, managerOpen]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, stream.text, stream.tools.length, todos]);

  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 176)}px`;
  }, [input]);

  /**
   * 「交给 AI」入口填进来的请求：只写输入框并聚焦，发不发送由用户决定。
   * 面板在关闭态是卸载的，所以入口先经 handoff store 把面板打开，这里再取走文本。
   */
  useEffect(() => {
    if (!handoff.prompt) return;
    setInput(handoff.prompt);
    consumeAiPrompt();
    inputRef.current?.focus();
  }, [handoff.prompt]);

  const doneTodos = todos.filter((todo) => todo.status === "done").length;
  const render = workspace?.render;
  const connected = !loading && Boolean(sessionId);
  const busy = running || booting;
  const hasStream = Boolean(stream.text || stream.reasoning || stream.tools.length || running);
  const showEmpty = !loading && messages.length === 0 && !hasStream;
  const filteredSessions = query.trim()
    ? sessions.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()))
    : sessions;

  function pickSuggestion(text: string) {
    setInput(text);
    inputRef.current?.focus();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center md:items-center md:p-4 lg:p-6">
      <button
        type="button"
        aria-label="关闭 AI 窗口"
        onClick={onClose}
        className="kerf-scrim absolute inset-0"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="KERF AI"
        className="kerf-pop kerf-window-in relative flex h-full w-full flex-col overflow-hidden border-kerf-line bg-kerf-bg/85 backdrop-blur-2xl md:h-[min(840px,calc(100vh-32px))] md:max-w-[1140px] md:rounded-kerf-3xl md:border"
      >
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-[272px] shrink-0 flex-col border-r border-kerf-line bg-kerf-alt/70 lg:flex">
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-kerf-line px-4">
              <span className="flex h-7 w-7 items-center justify-center rounded-kerf-sm bg-kerf-fg text-kerf-bg">
                <IconCube className="h-4 w-4" />
              </span>
              <span className="kerf-mono text-[11px] font-semibold tracking-[0.2em] text-kerf-fg">
                KERF AI
              </span>
              <span className="h-1.5 w-1.5 rounded-full bg-kerf-accent" />
            </div>

            <div className="shrink-0 p-3">
              <button
                type="button"
                onClick={() => void newSession()}
                disabled={busy}
                className="flex h-9 w-full items-center justify-center gap-2 rounded-kerf-md border border-kerf-line bg-kerf-card text-[12px] text-kerf-fg transition hover:bg-kerf-hover disabled:opacity-40"
              >
                <IconPlus className="h-4 w-4" />
                新对话
              </button>
            </div>

            <div className="shrink-0 px-3">
              <p className="kerf-mono px-2 pb-1.5 text-[9px] tracking-[0.18em] text-kerf-faint">工作区</p>
              <div className="rounded-kerf-md border border-kerf-line bg-kerf-card px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      workspace ? "bg-kerf-accent" : "bg-kerf-faint"
                    }`}
                  />
                  <span className="min-w-0 flex-1 truncate text-[11px] text-kerf-fg">
                    {workspace?.modelName ?? "未连接"}
                  </span>
                  {render?.ok ? (
                    <span className="kerf-mono shrink-0 text-[9px] text-kerf-faint">
                      {render.triangleCount ?? 0} TRI
                    </span>
                  ) : null}
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="kerf-mono min-w-0 truncate text-[9px] text-kerf-faint">
                    {render?.minWallMm != null
                      ? `壁厚 ${render.minWallMm.toFixed(2)} mm`
                      : workbench.scad
                        ? "建模页有未同步的改动"
                        : "未锚定模型"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void syncCurrent()}
                    disabled={!workbench.scad || !sessionId || syncing || running}
                    title={
                      workbench.scad
                        ? "把建模页当前源码和参数同步到 AI 工作区"
                        : "建模页渲染后可将当前模型同步给 AI"
                    }
                    className="kerf-mono shrink-0 rounded-full border border-kerf-line px-2 py-0.5 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg disabled:opacity-40"
                  >
                    {syncing ? "同步中…" : "同步当前"}
                  </button>
                </div>
              </div>
            </div>

            <div className="shrink-0 px-3 pt-3">
              <div className="flex items-center gap-2 rounded-kerf-md border border-kerf-line bg-kerf-card px-2.5">
                <IconSearch className="h-3.5 w-3.5 shrink-0 text-kerf-faint" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索对话"
                  className="h-8 min-w-0 flex-1 bg-transparent text-[11px] text-kerf-fg outline-none placeholder:text-kerf-faint"
                />
              </div>
            </div>

            <div className="kerf-no-scrollbar mt-1 min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              <p className="kerf-mono px-2 pb-1.5 pt-2.5 text-[9px] tracking-[0.18em] text-kerf-faint">
                最近
              </p>
              {filteredSessions.length === 0 ? (
                <p className="px-2 py-2 text-[11px] text-kerf-faint">
                  {query ? "没有匹配的对话" : "还没有对话"}
                </p>
              ) : (
                <div className="space-y-0.5">
                  {filteredSessions.map((item) => {
                    const active = item.id === sessionId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void loadSession(item.id)}
                        disabled={busy}
                        className={`flex w-full flex-col gap-0.5 rounded-kerf-md px-2.5 py-2 text-left transition disabled:opacity-60 ${
                          active ? "bg-kerf-active" : "hover:bg-kerf-hover"
                        }`}
                      >
                        <span
                          className={`truncate text-[12px] ${
                            active ? "text-kerf-fg" : "text-kerf-muted"
                          }`}
                        >
                          {item.title}
                        </span>
                        <span className="kerf-mono truncate text-[9px] text-kerf-faint">
                          {relativeTime(item.updatedAt)}
                          {item.messageCount ? ` · ${item.messageCount} 条` : ""}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="shrink-0 border-t border-kerf-line px-4 py-3">
              <div className="flex items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    connected ? "bg-kerf-ok" : loading ? "bg-kerf-faint" : "bg-kerf-danger"
                  }`}
                />
                <span className="kerf-mono min-w-0 flex-1 truncate text-[10px] text-kerf-muted">
                  {loading ? "正在连接 sidecar…" : connected ? "本地 sidecar 已连接" : "sidecar 未连接"}
                </span>
                <span className="kerf-mono text-[9px] text-kerf-faint">ESC</span>
              </div>
              <CapabilityBoundary />
            </div>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-14 shrink-0 items-center gap-2 border-b border-kerf-line px-4 lg:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-kerf-xs bg-kerf-fg text-kerf-bg lg:hidden">
                    <IconCube className="h-3.5 w-3.5" />
                  </span>
                  <span className="kerf-mono hidden text-[9px] tracking-[0.18em] text-kerf-faint lg:inline">
                    KERF AI
                  </span>
                  <span className="hidden h-3 w-px bg-kerf-line lg:block" />
                </span>
                <h2 className="min-w-0 truncate text-[13px] font-medium text-kerf-fg">
                  {sessionTitle || "新对话"}
                </h2>
                {running ? (
                  <span className="kerf-mono shrink-0 rounded-full border border-kerf-line px-2 py-0.5 text-[9px] text-kerf-muted">
                    生成中
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <select
                  value={sessionId ?? ""}
                  onChange={(event) => void loadSession(event.target.value)}
                  disabled={busy || sessions.length === 0}
                  title={sessionTitle || "会话"}
                  className="max-w-[136px] rounded-kerf-md border border-kerf-line bg-kerf-card px-2 py-1 text-[11px] text-kerf-fg outline-none lg:hidden"
                >
                  {sessions.length === 0 ? <option value="">新对话</option> : null}
                  {sessions.map((item) => (
                    <option key={item.id} value={item.id} className="bg-kerf-card text-kerf-fg">
                      {item.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void newSession()}
                  disabled={busy}
                  title="新建对话"
                  className="flex h-8 w-8 items-center justify-center rounded-kerf-md text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg disabled:opacity-40 lg:hidden"
                >
                  <IconPlus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void reloadModels()}
                  disabled={busy}
                  title="刷新模型列表"
                  className="flex h-8 w-8 items-center justify-center rounded-kerf-md text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg disabled:opacity-40"
                >
                  <IconRefresh className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="关闭（Esc）"
                  className="flex h-8 w-8 items-center justify-center rounded-kerf-md text-kerf-muted transition hover:bg-kerf-hover hover:text-kerf-fg"
                >
                  <IconClose className="h-4 w-4" />
                </button>
              </div>
            </header>

            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto flex min-h-full w-full max-w-[800px] flex-col px-4 py-5 lg:px-6">
                {loading && messages.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center py-16">
                    <p className="kerf-typing kerf-mono flex items-center gap-1.5 text-[11px] text-kerf-muted">
                      <span>●</span>
                      <span>●</span>
                      <span>●</span>
                      <span className="ml-2">正在连接 AI sidecar…</span>
                    </p>
                  </div>
                ) : null}

                {showEmpty ? (
                  <div className="flex flex-1 items-center justify-center py-6">
                    <EmptyState onPick={pickSuggestion} taskMode={taskMode} />
                  </div>
                ) : null}

                {todos.length > 0 && !showEmpty ? (
                  <div className="mb-5 rounded-kerf-lg border border-kerf-line bg-kerf-card px-3.5 py-3">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium text-kerf-fg">计划</span>
                      <span className="kerf-mono text-[9px] text-kerf-faint">
                        {doneTodos}/{todos.length}
                      </span>
                      <span className="ml-auto h-1 w-24 overflow-hidden rounded-full bg-kerf-line">
                        <span
                          className="block h-full rounded-full bg-kerf-accent transition-[width] duration-300"
                          style={{ width: `${todos.length ? (doneTodos / todos.length) * 100 : 0}%` }}
                        />
                      </span>
                    </div>
                    <ul className="kerf-no-scrollbar mt-2 max-h-32 space-y-1 overflow-y-auto">
                      {todos.map((todo) => (
                        <li
                          key={todo.id}
                          className={`flex gap-1.5 text-[10px] leading-4 ${
                            todo.status === "done"
                              ? "text-kerf-faint line-through"
                              : todo.status === "blocked"
                                ? "text-kerf-danger"
                                : todo.status === "in_progress"
                                  ? "text-kerf-fg"
                                  : "text-kerf-muted"
                          }`}
                        >
                          <span className="kerf-mono w-3 shrink-0">{todoGlyph(todo.status)}</span>
                          <span className="min-w-0 break-words">{todo.content}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {messages.length > 0 || hasStream ? (
                  <div className="space-y-6 pb-2">
                    {messages.map((message) =>
                      message.role === "user" ? (
                        <div key={message.id} className="flex justify-end">
                          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[18px_18px_6px_18px] bg-kerf-fg px-4 py-2.5 text-[13px] leading-6 text-kerf-bg">
                            {message.content}
                          </div>
                        </div>
                      ) : (
                        <AssistantBlock key={message.id}>
                          {message.reasoning ? (
                            <Reasoning text={message.reasoning} active={false} open={false} />
                          ) : null}
                          {message.toolCalls?.map((call) => (
                            <ToolCallCard key={call.id} call={call} />
                          ))}
                          {message.content ? <RichText text={message.content} /> : null}
                        </AssistantBlock>
                      ),
                    )}

                    {hasStream ? (
                      <AssistantBlock>
                        <Reasoning text={stream.reasoning} active={running} open={showReasoning} />
                        {stream.tools.map((call) => (
                          <ToolCallCard
                            key={call.id}
                            call={call}
                            onApproval={
                              call.status === "pending"
                                ? (decision) => void decide(call, decision)
                                : undefined
                            }
                          />
                        ))}
                        {stream.text ? (
                          <RichText text={stream.text} />
                        ) : (
                          <p className="kerf-typing kerf-mono flex items-center gap-1 text-[11px] text-kerf-muted">
                            <span>●</span>
                            <span>●</span>
                            <span>●</span>
                            <span className="ml-2">正在思考</span>
                          </p>
                        )}
                      </AssistantBlock>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="shrink-0 px-4 pb-4 lg:px-6">
              <div className="mx-auto w-full max-w-[800px]">
                {error ? (
                  <div className="mb-2 flex items-start gap-2 rounded-kerf-md border border-kerf-danger/40 bg-kerf-danger/10 px-3 py-2">
                    <p className="min-w-0 flex-1 text-[11px] leading-5 text-kerf-danger">{error}</p>
                    {!sessionId ? (
                      <button
                        type="button"
                        onClick={() => void bootstrap()}
                        disabled={loading}
                        className="kerf-mono shrink-0 rounded-full border border-kerf-danger/40 px-2 py-0.5 text-[9px] text-kerf-danger transition hover:bg-kerf-danger/10 disabled:opacity-40"
                      >
                        重试连接
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setError(null)}
                      className="shrink-0 text-kerf-danger/70 transition hover:text-kerf-danger"
                      aria-label="关闭错误提示"
                    >
                      <IconClose className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : null}

                {notice ? (
                  <div className="mb-2 flex items-center gap-2 rounded-kerf-md border border-kerf-line bg-kerf-card px-3 py-1.5">
                    <p className="min-w-0 flex-1 text-[10px] text-kerf-muted">{notice}</p>
                    <button
                      type="button"
                      onClick={() => setNotice(null)}
                      className="shrink-0 text-kerf-faint transition hover:text-kerf-fg"
                      aria-label="关闭提示"
                    >
                      <IconClose className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : null}

                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
                  <div className="rounded-kerf-2xl border border-kerf-line bg-kerf-card p-1.5 transition focus-within:border-kerf-line-strong">
                    <textarea
                      ref={inputRef}
                      rows={1}
                      value={input}
                      onChange={(event) => setInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void send();
                        }
                      }}
                      placeholder={
                        running
                          ? "生成中…可先输入，完成后再发送"
                          : taskMode
                            ? "说出目标，AI 先列计划再逐步执行…"
                            : "随心输入，描述你想做的修改…"
                      }
                      className="kerf-no-scrollbar max-h-44 w-full resize-none bg-transparent px-3 pb-1 pt-2.5 text-[13.5px] leading-6 text-kerf-fg outline-none placeholder:text-kerf-faint"
                    />
                    <div className="flex items-center gap-1 px-0.5 pb-0.5">
                      <button
                        type="button"
                        onClick={() => void syncCurrent()}
                        disabled={!workbench.scad || !sessionId || syncing || running}
                        title={
                          workbench.scad
                            ? "把建模页当前模型同步给 AI"
                            : "建模页渲染后可将当前模型同步给 AI"
                        }
                        className="kerf-mono flex h-7 min-w-0 items-center gap-1 rounded-full border border-kerf-line px-2.5 text-[10px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg disabled:opacity-40"
                      >
                        <IconPaperclip className="h-3 w-3 shrink-0" />
                        <span className="max-w-[120px] truncate">
                          {syncing ? "同步中…" : workbench.scad?.modelName ?? "未锚定模型"}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={toggleTaskMode}
                        disabled={running}
                        aria-pressed={taskMode}
                        title={
                          taskMode
                            ? "任务模式：先列计划再逐步执行闭环，每步改写都要你批准"
                            : "开启任务模式：AI 先列计划，再按渲染→检查→排盘→切片→发送的闭环逐步执行"
                        }
                        className={`kerf-mono flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[10px] transition disabled:opacity-40 ${
                          taskMode
                            ? "border-kerf-accent bg-kerf-accent-soft text-kerf-accent"
                            : "border-kerf-line text-kerf-muted hover:border-kerf-line-strong hover:text-kerf-fg"
                        }`}
                      >
                        <IconTasks className="h-3 w-3" />
                        任务模式
                      </button>
                      <button
                        type="button"
                        onClick={toggleApproval}
                        disabled={running || taskMode}
                        title={
                          taskMode
                            ? "任务模式固定逐步确认"
                            : approvalMode === "auto"
                              ? "工具自动执行，可切换为手动审批"
                              : "改写源码/参数前需要你批准"
                        }
                        className={`kerf-mono flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[10px] transition disabled:opacity-40 ${
                          approvalMode === "manual"
                            ? "border-kerf-warn/40 bg-kerf-warn/10 text-kerf-warn"
                            : "border-kerf-line text-kerf-muted hover:border-kerf-line-strong hover:text-kerf-fg"
                        }`}
                      >
                        <IconCheck className="h-3 w-3" />
                        {approvalMode === "auto" ? "自动执行" : "帮我批准"}
                      </button>
                      <span className="ml-auto" />
                      <button
                        type="button"
                        onClick={openModelManager}
                        disabled={running}
                        title="管理模型端点"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-kerf-line text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg disabled:opacity-40"
                      >
                        <IconSliders className="h-3.5 w-3.5" />
                      </button>
                      <span className="relative inline-flex shrink-0 items-center">
                        <select
                          value={modelId}
                          onChange={(event) => chooseModel(event.target.value)}
                          disabled={models.length === 0 || running}
                          title="模型"
                          className="kerf-mono max-w-[150px] appearance-none rounded-full border border-kerf-line bg-kerf-bg py-1.5 pl-2.5 pr-6 text-[10px] text-kerf-muted outline-none transition hover:border-kerf-line-strong disabled:opacity-50"
                        >
                          {models.length === 0 ? <option value="">未配置模型</option> : null}
                          {models.map((model) => (
                            <option
                              key={model.id}
                              value={model.id}
                              className="bg-kerf-card text-kerf-fg"
                            >
                              {model.label}
                              {model.available ? "" : "（不可用）"}
                              {model.tools === false ? "（不支持工具）" : ""}
                            </option>
                          ))}
                        </select>
                        <IconChevronDown className="pointer-events-none absolute right-2 h-3 w-3 text-kerf-faint" />
                      </span>
                      {running ? (
                        <button
                          type="button"
                          onClick={() => void stop()}
                          title="停止生成"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-kerf-danger/40 text-kerf-danger transition hover:bg-kerf-danger/10"
                        >
                          <IconStop className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button
                          type="submit"
                          disabled={!input.trim() || !modelId || booting}
                          title="发送（Enter）"
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-kerf-accent text-kerf-accent-fg transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          <IconArrowUp className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </form>
                <p className="mt-2 hidden text-center text-[9px] text-kerf-faint sm:block">
                  Enter 发送 · Shift+Enter 换行 · AI 读取并修改当前工作区
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
      {managerOpen ? (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-3 backdrop-blur-[2px] sm:items-center sm:p-6"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setManagerOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="模型管理"
            className="kerf-pop flex max-h-[88vh] w-full max-w-[600px] flex-col overflow-hidden rounded-kerf-2xl border border-kerf-line bg-kerf-bg/90 backdrop-blur-xl shadow-2xl"
          >
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-kerf-line px-4">
              <div className="flex items-center gap-2">
                <IconSliders className="h-3.5 w-3.5 text-kerf-muted" />
                <span className="text-[13px] font-medium text-kerf-fg">模型管理</span>
                <span className="kerf-mono rounded-full border border-kerf-line px-1.5 py-0.5 text-[9px] text-kerf-faint">
                  {providerDrafts.length}/12
                </span>
              </div>
              <button
                type="button"
                onClick={() => setManagerOpen(false)}
                title="关闭"
                className="flex h-7 w-7 items-center justify-center rounded-full text-kerf-faint transition hover:bg-kerf-hover hover:text-kerf-fg"
              >
                <IconClose className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="kerf-no-scrollbar min-h-0 flex-1 overflow-y-auto p-4">
              <p className="text-[11px] leading-5 text-kerf-muted">
                添加 OpenAI 兼容端点。密钥只保存在本机 sidecar 数据目录；Ollama 模型会自动发现，无需在这里添加。
              </p>

              <div className="mt-3 space-y-2.5">
                {providerDrafts.map((draft, index) => {
                  const test = draft.id ? providerTests[draft.id] : undefined;
                  const update = (patch: Partial<ProviderDraft>) =>
                    setProviderDrafts((previous) =>
                      previous.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, ...patch } : item,
                      ),
                    );
                  return (
                    <div
                      key={draft.id ?? `new-${index}`}
                      className="rounded-kerf-lg border border-kerf-line bg-kerf-card p-3"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          value={draft.label}
                          onChange={(event) => update({ label: event.target.value })}
                          placeholder="名称（例如 DeepSeek）"
                          className="min-w-0 flex-1 bg-transparent text-[12px] font-medium text-kerf-fg outline-none placeholder:text-kerf-faint"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setProviderDrafts((previous) =>
                              previous.filter((_, itemIndex) => itemIndex !== index),
                            )
                          }
                          title="移除端点"
                          className="flex h-6 w-6 items-center justify-center rounded-full text-kerf-faint transition hover:bg-kerf-hover hover:text-kerf-danger"
                        >
                          <IconClose className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          value={draft.baseUrl}
                          onChange={(event) => update({ baseUrl: event.target.value })}
                          placeholder="Base URL（以 /v1 结尾）"
                          spellCheck={false}
                          className="kerf-mono h-8 rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2.5 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong placeholder:text-kerf-faint"
                        />
                        <input
                          value={draft.model}
                          onChange={(event) => update({ model: event.target.value })}
                          placeholder="模型名"
                          spellCheck={false}
                          className="kerf-mono h-8 rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2.5 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong placeholder:text-kerf-faint"
                        />
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <input
                          type="password"
                          value={draft.apiKey}
                          onChange={(event) =>
                            update({ apiKey: event.target.value, clearKey: false })
                          }
                          placeholder={
                            draft.hasKey && !draft.clearKey
                              ? "密钥已保存，留空不改"
                              : "API Key（本地端点可留空）"
                          }
                          autoComplete="new-password"
                          className="kerf-mono h-8 min-w-0 flex-1 rounded-kerf-sm border border-kerf-line bg-kerf-bg px-2.5 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong placeholder:text-kerf-faint"
                        />
                        {draft.hasKey ? (
                          <button
                            type="button"
                            onClick={() => update({ clearKey: !draft.clearKey, apiKey: "" })}
                            className="kerf-mono shrink-0 rounded-full border border-kerf-line px-2 py-1 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg"
                          >
                            {draft.clearKey ? "保留密钥" : "清除密钥"}
                          </button>
                        ) : null}
                      </div>
                      <div className="mt-2 flex min-h-[24px] items-center gap-2">
                        <button
                          type="button"
                          disabled={!draft.id || testingProvider === draft.id}
                          onClick={() => void testProvider(draft)}
                          title={draft.id ? "测试已保存的连接" : "先保存再测试"}
                          className="kerf-mono shrink-0 rounded-full border border-kerf-line px-2 py-0.5 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg disabled:opacity-40"
                        >
                          {testingProvider === draft.id ? "测试中…" : "测试连接"}
                        </button>
                        {test ? (
                          <span
                            title={test.hint || test.message}
                            className={`kerf-mono min-w-0 truncate text-[9px] ${
                              test.ok ? "text-kerf-accent" : "text-kerf-danger"
                            }`}
                          >
                            {test.message}
                            {test.latencyMs != null ? ` · ${test.latencyMs} ms` : ""}
                          </span>
                        ) : !draft.id ? (
                          <span className="text-[9px] text-kerf-faint">保存后可测试</span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {providerDrafts.length === 0 ? (
                  <p className="rounded-kerf-lg border border-dashed border-kerf-line px-3 py-6 text-center text-[11px] text-kerf-faint">
                    还没有自定义端点
                  </p>
                ) : null}
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {PROVIDER_TEMPLATES.map((template) => (
                  <button
                    key={template.label}
                    type="button"
                    onClick={() =>
                      setProviderDrafts((previous) => [
                        ...previous,
                        {
                          label: template.label,
                          baseUrl: template.baseUrl,
                          model: template.model,
                          apiKey: "",
                          hasKey: false,
                          clearKey: false,
                        },
                      ])
                    }
                    className="kerf-mono rounded-full border border-kerf-line px-2.5 py-1 text-[9px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg"
                  >
                    + {template.label}
                  </button>
                ))}
              </div>

              {managerError ? (
                <p className="mt-3 text-[11px] leading-5 text-kerf-danger">{managerError}</p>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-kerf-line px-4 py-3">
              <button
                type="button"
                onClick={() => void reloadModels()}
                className="kerf-mono flex items-center gap-1 rounded-full border border-kerf-line px-2.5 py-1.5 text-[10px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg"
              >
                <IconRefresh className="h-3 w-3" />
                刷新模型列表
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setManagerOpen(false)}
                  className="rounded-full border border-kerf-line px-3 py-1.5 text-[11px] text-kerf-muted transition hover:border-kerf-line-strong hover:text-kerf-fg"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void saveProviders()}
                  disabled={savingProviders}
                  className="rounded-full bg-kerf-accent px-3.5 py-1.5 text-[11px] font-medium text-kerf-accent-fg transition hover:opacity-85 disabled:opacity-40"
                >
                  {savingProviders ? "保存中…" : "保存"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
