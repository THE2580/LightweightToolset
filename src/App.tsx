import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AnimatePresence, motion, Reorder, useDragControls } from "framer-motion";
import packageJson from "../package.json";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject, WheelEvent as ReactWheelEvent } from "react";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Bell,
  BellOff,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Check,
  ChartNoAxesColumn,
  Clock,
  ClipboardList,
  Copy,
  Crop,
  File as FileIcon,
  FileText,
  Film,
  Gauge,
  FileArchive,
  FolderOpen,
  GripVertical,
  History as HistoryIcon,
  Home,
  Image as ImageIcon,
  Info,
  Keyboard,
  Link,
  Link2Off,
  Maximize2,
  Minus,
  Monitor,
  Music,
  MousePointer2,
  Moon,
  Pause,
  Pencil,
  PanelLeftClose,
  PanelLeftOpen,
  KeyRound,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Settings,
  Smartphone,
  Sun,
  Terminal,
  FlaskConical,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { type FocusEvent, type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { installShortcutNotifyBridge, chordFromEvent } from "./shortcutNotify";
import { ShortcutTipIcon } from "./shortcutTipIcon";
import "./App.css";

type ThemeMode = "system" | "light" | "dark";
type CloseBehavior = "quit" | "tray";
type SettingsTab = "general" | "hotkey" | "logs" | "experimental" | "about";

type HotkeyKind = "global" | "listen";

type Tool = {
  id: string;
  name: string;
  description: string;
  hotkey: string;
  /** 触发类型：全局热键（RegisterHotKey）或键鼠监听（低级钩子）。 */
  hotkeyKind: HotkeyKind;
  /** 非空表示该快捷键当前不可用（被占用 / 配置冲突），用于行内红标记。 */
  hotkeyError: string | null;
  enabled: boolean;
  implemented: boolean;
  supportsHotkey: boolean;
  workerRunning: boolean;
};

type HotkeyItem = Tool & {
  group: "app" | "tool";
  displayName: string;
};

type ClipboardEntry = {
  id: string;
  text: string;
  title: string;
  source: string;
  createdAt: number;
  lastCopiedAt: number;
  lastUsedAt: number | null;
  pinnedAt: number | null;
  deletedAt: number | null;
  copyCount: number;
  useCount: number;
};

type ClipboardSettings = {
  listening: boolean;
  retentionDays: number;
  maxTextBytes: number;
  panelWidth: number;
  panelHeight: number;
};

type ShortcutTipEntry = {
  id: string;
  keys: string;
  label: string;
  enabled: boolean;
  preset: boolean;
  createdAt: number;
  triggeredCount: number;
  appHotkey?: string | null;
  available: boolean;
};

/// 提示编辑草稿：keys 为空表示尚未录制。
type ShortcutTipDraft = { id?: string; keys: string; label: string; preset: boolean };

type ShortcutTipSortRule = "name" | "created" | "count";

type ShortcutTipAppearance = {
  mode: "auto" | "light" | "dark";
  lightBlur: number;
  lightTint: number;
  darkBlur: number;
  darkTint: number;
  animation: "fade" | "slide_up" | "slide_down";
  durationMs: number;
  lightChipBg: string;
  lightChipBorder: string;
  lightChipText: string;
  darkChipBg: string;
  darkChipBorder: string;
  darkChipText: string;
  position: [number, number] | null;
};

type ShortcutTipSnapshot = {
  settings: { notifications: boolean };
  tips: ShortcutTipEntry[];
  appearance: ShortcutTipAppearance;
};

type ClipboardSnapshot = {
  settings: ClipboardSettings;
  stats: {
    historyCount: number;
    pinnedCount: number;
    trashCount: number;
    storageBytes: number;
    skippedTooLong: number;
    lastCleanupAt: number | null;
  };
  listeningActive: boolean;
};

type ClipboardQueryResult = {
  entries: ClipboardEntry[];
  total: number;
};

type AppUsageRange = "day" | "week" | "month" | "year";
type AppUsageProcessFilter = "all" | "mapped" | "unmapped" | "monitored" | "ignored";

type AppUsageSettings = {
  afkThresholdSec: number;
};

type AppUsageSnapshot = {
  today: string;
  activeProcess: string | null;
  isAfk: boolean;
  running: boolean;
  storageBytes: number;
  settings: AppUsageSettings;
  aliases: Record<string, string>;
  disabledProcesses: string[];
  days: Record<string, Record<string, number>>;
  hours: Record<string, Record<string, Record<string, number>>>;
};

type AppUsageTrendPoint = {
  label: string;
  axisLabel?: string;
  hoverLabel?: string;
  elapsed: boolean;
  seconds: number;
  targeted: boolean;
  topApps: Array<{ displayName: string; seconds: number }>;
};

type AppUsageTrendKey = {
  key: string;
  label: string;
  axisLabel?: string;
  hoverLabel?: string;
  elapsed?: boolean;
};

type AppUsageProcessRow = {
  processName: string;
  displayName: string;
  alias: string;
  monitored: boolean;
  seconds: number;
};

type KeyUsageSnapshot = {
  today: string;
  running: boolean;
  storageBytes: number;
  days: Record<string, Record<string, number>>;
  hours: Record<string, Record<string, Record<string, number>>>;
};

type KeyUsageTrendPoint = {
  label: string;
  axisLabel?: string;
  hoverLabel?: string;
  elapsed: boolean;
  count: number;
  topKeys: Array<{ key: string; count: number }>;
};

type KeyUsageCategory = "character" | "modifier" | "navigation" | "function" | "editing" | "numpad" | "mouse" | "other";

type TimerKind = "stopwatch" | "countdown";
type TimerStatus = "paused" | "running" | "finished";

type TimerEntry = {
  id: string;
  name: string;
  note: string;
  kind: TimerKind;
  status: TimerStatus;
  elapsedMs: number;
  durationMs: number | null;
  remainingMs: number | null;
  progress: number;
  notificationsEnabled: boolean;
  order: number;
  finishedAtMs: number | null;
};

type TimerSnapshot = {
  running: boolean;
  storageBytes: number;
  timers: TimerEntry[];
};

type TimerCreateDraft = {
  name: string;
  hours: string;
  minutes: string;
  seconds: string;
  notificationsEnabled: boolean;
};

type WindowPinnerSnapshot = {
  windows: Array<{ hwnd: number; title: string }>;
  maxPins: number;
};

type WindowPinnerAction = { snapshot: WindowPinnerSnapshot; message: string };

type TimerDurationField = "hours" | "minutes" | "seconds";
type TimerDurationParts = Pick<TimerCreateDraft, TimerDurationField>;

const TIMER_LAYOUT_TRANSITION = { type: "spring", stiffness: 680, damping: 52, mass: 0.75 } as const;
const TIMER_DRAG_TRANSITION = { type: "spring", stiffness: 640, damping: 46, mass: 0.7 } as const;

function timerFreeWindowLabel(id: string) {
  return `tool-timer-free-${id.replace(/[^a-zA-Z0-9-]/g, "_")}`;
}

function waitForWindowCreated(webviewWindow: WebviewWindow, label: string) {
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const timeout = window.setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error(`${label} 创建超时`));
      }
    }, 1500);

    webviewWindow.once("tauri://created", () => {
      if (!done) {
        done = true;
        window.clearTimeout(timeout);
        resolve();
      }
    });
    webviewWindow.once("tauri://error", (event) => {
      if (!done) {
        done = true;
        window.clearTimeout(timeout);
        reject(new Error(String(event.payload)));
      }
    });
  });
}

async function openFreeWindow(label: string, url: string, title: string) {
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.unminimize().catch(() => undefined);
    await existing.show().catch(() => undefined);
    await existing.setFocus().catch(() => undefined);
    return;
  }

  const mainWindow = getCurrentWindow();
  const mainScaleFactor = await mainWindow.scaleFactor();
  const mainSize = (await mainWindow.innerSize()).toLogical(mainScaleFactor);
  const width = Math.max(360, mainSize.width / 2);
  const height = Math.max(240, mainSize.height / 2);
  const created = new WebviewWindow(label, {
    url,
    title,
    width,
    height,
    minWidth: Math.max(300, width - 20),
    minHeight: Math.max(180, height - 10),
    resizable: true,
    decorations: false,
    maximizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    visible: false,
    focus: false,
  });
  await waitForWindowCreated(created, title);
  await created.center();
  await created.show();
  await created.setFocus();
}

async function closeFreeWindow(label: string) {
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.close();
  }
}

async function getOpenFreeWindowLabels() {
  const windows = await WebviewWindow.getAll();
  return windows
    .map((window) => window.label)
    .filter((label) => label === "tool-timer-clock" || label.startsWith("tool-timer-free-"));
}

function sameTimerOrder(first: string[], second: string[]) {
  return first.length === second.length && first.every((id, index) => id === second[index]);
}

type ToastMessage = {
  id: number;
  text: string;
};

const GLOBAL_TOAST_EVENT = "lightweight-toolset:toast";
let nextToastId = 1;

type AppSettings = {
  tools: Record<string, boolean>;
  /** 快捷键触发类型：只记录显式切换过的条目，缺省按 global 处理。 */
  hotkeyKinds: Record<string, string>;
  theme: ThemeMode;
  autoStart: boolean;
  silentStart: boolean;
  mainWindowAlwaysOnTop: boolean;
  autoCheckUpdates: boolean;
  showUpdateNotification: boolean;
  windowTitle: string;
  closeBehavior: CloseBehavior;
  developerMode: boolean;
  experimentalEnabled: boolean;
  storagePath: string;
  screenshotManualSaveDir: string;
  screenshotQuickSaveDir: string;
  screenshotPalette: string[];
  screenshotFileTemplate: string;
  screenshotDimColor: string;
  screenshotDimOpacity: number;
  screenshotMagnifierGrid: boolean;
  screenshotMagnifierGridColor: string;
  screenshotGuidesMode: string;
  screenshotGuidesColor: string;
  screenshotCursorGuideColor: string;
  screenshotGuidesWidth: number;
  screenshotCursorGuideWidth: number;
  screenshotPinLock: string;
  screenshotPinDoubleClick: string;
  screenshotPinConfirmClose: boolean;
  screenshotPinShadow: boolean;
  screenshotPinHistory: number;
  screenshotPinAutoCopyText: boolean;
  /** 截图 UI 检测：none / window / window_ui（后者本轮未实现）。 */
  screenshotUiDetection: UiDetectionMode;
  /** 跳过标注并自动保存：off / ctrl。 */
  screenshotQuickSaveMode: string;
};

type SettingsPatch = Partial<Omit<AppSettings, "tools" | "autoStart">>;

type AppSnapshot = {
  tools: Tool[];
  appHotkeys: Tool[];
  coldStartMs: number;
  settings: AppSettings;
  runtimeReady: boolean;
  runtimeError: string | null;
  devBuild: boolean;
};

type CaptureHotkeyDraft = {
  display: string;
  value: string;
};

type DebugLogEntry = {
  timestampMs: number;
  level: string;
  message: string;
};

type UpdateNotice = {
  phase: "available" | "up-to-date" | "error";
  title: string;
  message: string;
  releaseNotes?: string;
  releaseUrl?: string;
  downloadUrl?: string;
};

type LatestReleaseInfo = {
  tag: string;
  releaseNotes?: string;
  releaseUrl: string;
  downloadUrl?: string;
};

type HotkeyNotice = {
  phase: "success" | "error";
  title: string;
  message: string;
  detail?: {
    kind: "plain-error" | "conflict";
    hotkey?: string;
    toolName?: string;
  };
};

type View = "home" | "settings" | "tool";

type NavigationTarget = {
  view: View;
  toolId?: string;
};

const DEFAULT_TITLE = "轻量化工具集";
const APP_NAME = "LightweightToolset";
const APP_SUBTITLE = "Windows 桌面工具集";
const APP_VERSION = packageJson.version;
const GITHUB_REPO = "THE2580/LightweightToolset";
const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
const GITHUB_API_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_RAW_PACKAGE_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/master/package.json`;
const AUTHOR_EMAILS = ["2021289500@qq.com", "liangneng20060725@gmail.com"];
const toolIcons = {
  screenshot: Crop,
  clipboard: ClipboardList,
  app_usage: ChartNoAxesColumn,
  key_usage: Keyboard,
  timer: Clock,
  window_pinner: Pin,
  shortcut_tip: ShortcutTipIcon,
  lan_share: ArrowLeftRight,
};
const HOTKEY_MODIFIERS = new Set(["CTRL", "CONTROL", "ALT", "SHIFT", "META", "SUPER", "CMD", "COMMAND"]);
const TOAST_DURATION_MS = 2400;
const WINDOW_PIN_LIMITS = [1, 5, 10, 15, 20] as const;
const CLIPBOARD_PAGE_SIZE = 10;
const LOG_LEVEL_OPTIONS = [
  {
    label: "General",
    options: [
      { label: "All", value: "all" },
      { label: "App", value: "app" },
      { label: "System", value: "system" },
      { label: "Settings", value: "settings" },
      { label: "Storage", value: "storage" },
      { label: "Hotkey", value: "hotkey" },
      { label: "Window", value: "window" },
      { label: "Frontend", value: "frontend" },
      { label: "Update", value: "update" },
      { label: "Error", value: "error" },
    ],
  },
  {
    label: "Tools",
    options: [
      { label: "Clipboard", value: "clipboard" },
      { label: "App usage", value: "app_usage" },
      { label: "Key usage", value: "key_usage" },
      { label: "Timer", value: "timer" },
    ],
  },
];

type SegmentedOption<T extends string | number> = { label: ReactNode; value: T; disabled?: boolean };

function SegmentedControl<T extends string | number>({
  ariaLabel,
  className = "",
  onChange,
  options,
  value,
}: {
  ariaLabel: string;
  className?: string;
  onChange: (value: T) => void;
  options: Array<SegmentedOption<T>>;
  value: T;
}) {
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const [displayIndex, setDisplayIndex] = useState(selectedIndex);
  const [animate, setAnimate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pendingUserValueRef = useRef<T | null>(null);

  useEffect(() => {
    setDisplayIndex(selectedIndex);
    if (pendingUserValueRef.current === value) {
      pendingUserValueRef.current = null;
      return;
    }
    setAnimate(false);
  }, [selectedIndex, value]);

  const indexAt = useCallback((clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return selectedIndex;
    const inset = 3;
    const trackWidth = Math.max(1, rect.width - inset * 2);
    return Math.max(0, Math.min(options.length - 1, Math.floor(((clientX - rect.left - inset) / trackWidth) * options.length)));
  }, [options.length, selectedIndex]);

  function selectIndex(index: number) {
    if (options[index]?.disabled) {
      // 置灰档位不可选：拖到这里或点击都回到当前值。
      setDisplayIndex(selectedIndex);
      return;
    }
    setAnimate(true);
    setDisplayIndex(index);
    if (options[index].value !== value) {
      pendingUserValueRef.current = options[index].value;
      onChange(options[index].value);
    }
  }

  function startDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setAnimate(false);
    setDragging(true);
    setDisplayIndex(indexAt(event.clientX));
  }

  function moveDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    if (!dragging) return;
    const index = indexAt(event.clientX);
    if (!options[index]?.disabled) setDisplayIndex(index);
  }

  function finishDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    if (!dragging) return;
    const index = indexAt(event.clientX);
    setDragging(false);
    selectIndex(index);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  return (
    <div
      aria-label={ariaLabel}
      className={`segmented ${animate ? "animate" : ""} ${className}`.trim()}
      ref={trackRef}
      role="tablist"
      style={{ "--segment-count": options.length, "--segment-index": displayIndex } as CSSProperties}
    >
      <span
        aria-hidden="true"
        className={`segmented-slider ${dragging ? "dragging" : ""}`}
        onPointerCancel={() => { setDragging(false); setDisplayIndex(selectedIndex); }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
      />
      {options.map((option, index) => (
        <button
          aria-selected={index === selectedIndex}
          className={`${index === selectedIndex ? "active" : ""} ${option.disabled ? "disabled" : ""}`.trim()}
          disabled={option.disabled}
          key={String(option.value)}
          onClick={() => selectIndex(index)}
          role="tab"
          title={option.disabled ? "后续版本支持" : undefined}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function isTextInputTarget(target: EventTarget | null) {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) {
    return false;
  }
  return element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
}

/// 快捷键录制框：录制态要把方向键留给录制，页面的方向键导航必须让路（否则录不进方向键）。
function isHotkeyRecordingTarget(target: EventTarget | null) {
  const element = target instanceof HTMLElement ? target : null;
  return Boolean(element?.closest("[data-hotkey-capture]"));
}

function useUpdateChecker(settings?: AppSettings) {
  const [updateStatus, setUpdateStatus] = useState("当前已是最新版本");
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<UpdateNotice | null>(null);
  const [updateNoticeClosing, setUpdateNoticeClosing] = useState(false);
  const [autoCheckAttempted, setAutoCheckAttempted] = useState(false);
  const checkingRef = useRef(false);

  const checkUpdates = useCallback(async (manual = true) => {
    if (checkingRef.current) {
      return;
    }
    checkingRef.current = true;
    setCheckingUpdates(true);
    setUpdateStatus("正在检查更新...");
    void invoke("push_frontend_debug_log", {
      level: "update",
      message: `update.check.started manual=${manual} current=${APP_VERSION}`,
    });
    try {
      const latest = await fetchLatestReleaseInfo(APP_VERSION);
      if (!latest) {
        void invoke("push_frontend_debug_log", { level: "update", message: "update.check.no_release" });
        setUpdateStatus("暂无发布版本");
        if (manual) {
          setUpdateNoticeClosing(false);
          setUpdateNotice({
            phase: "up-to-date",
            title: "当前已经是最新版本",
            message: "远端仓库暂未发布正式 Release，当前版本无需更新。",
          });
        }
        return;
      }
      const tag = latest.tag;
      if (!isRemoteVersionNewer(tag, APP_VERSION)) {
        void invoke("push_frontend_debug_log", {
          level: "update",
          message: `update.check.up_to_date current=${APP_VERSION} remote=${tag || "none"}`,
        });
        setUpdateStatus("当前已是最新版本");
        if (manual) {
          setUpdateNoticeClosing(false);
          setUpdateNotice({
            phase: "up-to-date",
            title: "当前已经是最新版本",
            message: `当前版本 v${APP_VERSION}，未发现可用更新。`,
          });
        }
        return;
      }
      void invoke("push_frontend_debug_log", {
        level: "update",
        message: `update.check.available current=${APP_VERSION} remote=${tag} download=${latest.downloadUrl ? "yes" : "none"}`,
      });
      const notice = {
        phase: "available" as const,
        title: `发现新版本 ${tag}`,
        message: `当前版本 v${APP_VERSION}，建议更新以获得最新改进。`,
        releaseNotes: latest.releaseNotes?.trim() || "本次 Release 暂未填写更新日志。",
        releaseUrl: latest.releaseUrl,
        downloadUrl: latest.downloadUrl,
      };
      setUpdateStatus(`发现新版本 ${tag}`);
      if (manual || settings?.showUpdateNotification) {
        setUpdateNoticeClosing(false);
        setUpdateNotice(notice);
      }
    } catch (reason) {
      const message = `检查失败：${String(reason)}`;
      void invoke("push_frontend_debug_log", {
        level: "error",
        message: `update.check.failed error=${String(reason)}`,
      });
      setUpdateStatus(message);
      if (manual) {
        setUpdateNoticeClosing(false);
        setUpdateNotice({
          phase: "error",
          title: "检查更新失败",
          message,
        });
      }
    } finally {
      checkingRef.current = false;
      setCheckingUpdates(false);
    }
  }, [settings?.showUpdateNotification]);

  useEffect(() => {
    if (!settings?.autoCheckUpdates) {
      setAutoCheckAttempted(false);
      return;
    }
    if (autoCheckAttempted) {
      return;
    }
    setAutoCheckAttempted(true);
    void checkUpdates(false);
  }, [autoCheckAttempted, checkUpdates, settings?.autoCheckUpdates]);

  function closeUpdateNotice() {
    setUpdateNoticeClosing(true);
    window.setTimeout(() => {
      setUpdateNotice(null);
      setUpdateNoticeClosing(false);
    }, 180);
  }

  return {
    checkingUpdates,
    checkUpdates,
    closeUpdateNotice,
    updateNotice,
    updateNoticeClosing,
    updateStatus,
  };
}

function useToastQueue(durationMs = TOAST_DURATION_MS, renderToast = false) {
  const [current, setCurrent] = useState<ToastMessage | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearCurrent = useCallback(() => {
    setCurrent(null);
    timerRef.current = null;
  }, []);

  const pushToast = useCallback((text: string) => {
    const next = { id: nextToastId, text };
    nextToastId += 1;
    window.dispatchEvent(new CustomEvent<ToastMessage>(GLOBAL_TOAST_EVENT, { detail: next }));
  }, []);

  useEffect(() => {
    if (!renderToast) {
      return;
    }
    function handleToast(event: Event) {
      const next = (event as CustomEvent<ToastMessage>).detail;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setCurrent(next);
      timerRef.current = window.setTimeout(clearCurrent, durationMs);
    }
    window.addEventListener(GLOBAL_TOAST_EVENT, handleToast);
    return () => {
      window.removeEventListener(GLOBAL_TOAST_EVENT, handleToast);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [clearCurrent, durationMs, renderToast]);

  return { pushToast, toast: current };
}

function App() {
  const [view, setView] = useState<View>("home");
  const [activeTool, setActiveTool] = useState<Tool | null>(null);
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyToolId, setBusyToolId] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [history, setHistory] = useState<NavigationTarget[]>([{ view: "home" }]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [contentScrolled, setContentScrolled] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");

  const tools = snapshot?.tools ?? [];
  const settings = snapshot?.settings;
  const updateChecker = useUpdateChecker(settings);
  const { pushToast: pushAppToast, toast: appToast } = useToastQueue(TOAST_DURATION_MS, true);
  const windowTitle = settings?.windowTitle || DEFAULT_TITLE;
  // 自绘标题栏显示值：开发版在用户设置的标题后追加标识，输入框仍显示原文。
  const displayedWindowTitle = snapshot?.devBuild ? `${windowTitle}（开发版）` : windowTitle;
  const isHistoryBackAvailable = canNavigateHistory(-1);
  const isHistoryForwardAvailable = canNavigateHistory(1);
  const sidebarTargets = useMemo(() => {
    const targets: Array<{ label: string; target: NavigationTarget }> = [{ label: "首页", target: { view: "home" } }];
    const enabledTools = tools.filter((tool) => tool.enabled);
    targets.push(...enabledTools.map((tool) => ({ label: tool.name, target: { view: "tool", toolId: tool.id } as NavigationTarget })));
    targets.push({ label: "设置", target: { view: "settings" } });
    return targets;
  }, [tools]);

  const loadSnapshot = useCallback(async () => {
    try {
      const nextSnapshot = await invoke<AppSnapshot>("get_app_snapshot");
      setSnapshot(nextSnapshot);
      setError(nextSnapshot.runtimeError);
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  useEffect(() => {
    const disposers: (() => void)[] = [];
    void loadSnapshot();
    void listen("app-runtime-state-changed", () => void loadSnapshot())
      .then((nextDispose) => { disposers.push(nextDispose); })
      .catch((reason) => setError(String(reason)));
    // 贴图右键菜单里切换「划词后自动复制」时，工具页的开关跟着刷新。
    void listen("screenshot-pin-auto-copy-changed", () => void loadSnapshot())
      .then((nextDispose) => { disposers.push(nextDispose); })
      .catch((reason) => setError(String(reason)));
    // 工具启用成功但快捷键注册失败（键被占用等）：用轻提示告知，不阻塞工具使用。
    void listen<string>("tool-hotkey-warning", ({ payload }) => pushAppToast(payload))
      .then((nextDispose) => { disposers.push(nextDispose); })
      .catch((reason) => setError(String(reason)));
    return () => disposers.forEach((dispose) => dispose());
  }, [loadSnapshot, pushAppToast]);

  useEffect(() => {
    const theme = settings?.theme ?? "system";
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      document.documentElement.dataset.theme = theme === "system"
        ? (media.matches ? "dark" : "light")
        : theme;
    };
    applyTheme();
    if (theme !== "system") return;
    media.addEventListener("change", applyTheme);
    return () => media.removeEventListener("change", applyTheme);
  }, [settings?.theme]);

  async function setToolEnabled(tool: Tool, enabled: boolean) {
    setBusyToolId(tool.id);
    try {
      const nextSnapshot = await invoke<AppSnapshot>("set_tool_enabled", {
        toolId: tool.id,
        enabled,
      });
      setSnapshot(nextSnapshot);
      if (!enabled) {
        setHistory((entries) => entries.map((entry) => (entry.view === "tool" && entry.toolId === tool.id ? { view: "home" } : entry)));
      }
      if (activeTool?.id === tool.id) {
        const nextTool = nextSnapshot.tools.find((candidate) => candidate.id === tool.id) ?? null;
        if (nextTool?.enabled) {
          setActiveTool(nextTool);
        } else {
          setActiveTool(null);
          applyNavigation({ view: "home" }, nextSnapshot.tools);
        }
      }
      setError(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusyToolId(null);
    }
  }

  const updateSettings = useCallback(async (patch: SettingsPatch) => {
    try {
      setSnapshot(await invoke<AppSnapshot>("update_app_settings", { patch }));
      setError(null);
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  async function setAutoStartEnabled(enabled: boolean) {
    try {
      setSnapshot(await invoke<AppSnapshot>("set_auto_start_enabled", { enabled }));
      setError(null);
    } catch (reason) {
      setError(String(reason));
    }
  }

  function isNavigationAllowed(target: NavigationTarget, sourceTools = tools) {
    if (target.view !== "tool") {
      return true;
    }
    return Boolean(target.toolId && sourceTools.some((tool) => tool.id === target.toolId && tool.enabled));
  }

  function applyNavigation(target: NavigationTarget, sourceTools = tools) {
    if (!isNavigationAllowed(target, sourceTools)) {
      return false;
    }
    setView(target.view);
    setActiveTool(target.toolId ? sourceTools.find((tool) => tool.id === target.toolId && tool.enabled) ?? null : null);
    return true;
  }

  function navigate(target: NavigationTarget) {
    if (!isNavigationAllowed(target)) {
      return;
    }
    const current = history[historyIndex];
    if (current.view === target.view && current.toolId === target.toolId) {
      return;
    }

    const nextHistory = [...history.slice(0, historyIndex + 1), target];
    setHistory(nextHistory);
    setHistoryIndex(nextHistory.length - 1);
    applyNavigation(target);
  }

  function findNavigableHistoryIndex(direction: -1 | 1) {
    for (let index = historyIndex + direction; index >= 0 && index < history.length; index += direction) {
      if (isNavigationAllowed(history[index])) {
        return index;
      }
    }
    return -1;
  }

  function canNavigateHistory(direction: -1 | 1) {
    return findNavigableHistoryIndex(direction) !== -1;
  }

  function navigateHistory(direction: -1 | 1) {
    const nextIndex = findNavigableHistoryIndex(direction);
    if (nextIndex === -1) {
      return;
    }
    const target = history[nextIndex];
    if (!target) {
      return;
    }

    setHistoryIndex(nextIndex);
    applyNavigation(target);
  }

  function openTool(tool: Tool) {
    if (!tool.enabled) {
      return;
    }
    navigate({ view: "tool", toolId: tool.id });
  }

  function openSettingsTab(tab: SettingsTab) {
    setSettingsInitialTab(tab);
    navigate({ view: "settings" });
  }

  useEffect(() => {
    function currentSidebarIndex() {
      if (view === "tool" && activeTool) {
        const index = sidebarTargets.findIndex((item) => item.target.view === "tool" && item.target.toolId === activeTool.id);
        return index === -1 ? 0 : index;
      }
      const index = sidebarTargets.findIndex((item) => item.target.view === view);
      return index === -1 ? 0 : index;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isTextInputTarget(event.target) || isHotkeyRecordingTarget(event.target)) {
        return;
      }
      const element = event.target instanceof HTMLElement ? event.target : null;
      if (element?.closest('[role="dialog"]')) {
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
        return;
      }
      if (sidebarTargets.length === 0) {
        return;
      }

      const direction = event.key === "ArrowUp" ? -1 : 1;
      const currentIndex = currentSidebarIndex();
      const nextIndex = Math.max(0, Math.min(currentIndex + direction, sidebarTargets.length - 1));
      if (nextIndex === currentIndex) {
        return;
      }
      const next = sidebarTargets[nextIndex];
      if (!next) {
        return;
      }

      event.preventDefault();
      if (next.target.view === "settings") {
        setSettingsInitialTab("general");
      }
      navigate(next.target);
      pushAppToast(`${event.key === "ArrowUp" ? "↑" : "↓"} ${next.label}`);
    }

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [activeTool, history, historyIndex, pushAppToast, sidebarTargets, view]);

  useEffect(() => installShortcutNotifyBridge(), []);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    void listen<string>("navigate-tool", (event) => {
      const tool = tools.find((candidate) => candidate.id === event.payload);
      if (tool) {
        openTool(tool);
      }
    }).then((unlisten) => {
      dispose = unlisten;
    });
    return () => {
      dispose?.();
    };
  }, [tools, history, historyIndex]);

  function handleTitlebarMouseDown(event: MouseEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) {
      return;
    }
    void getCurrentWindow().startDragging();
  }

  return (
    <div className="app-shell" onContextMenu={(event) => event.preventDefault()}>
      <header className="window-chrome">
        <div className="window-drag-area" onMouseDown={handleTitlebarMouseDown}>
          <span className="window-title">{displayedWindowTitle}</span>
          {sidebarCollapsed ? (
            <div className="title-history-controls" aria-label="浏览历史">
              <button aria-label="后退" disabled={!isHistoryBackAvailable} onClick={() => navigateHistory(-1)} type="button">
                <ChevronLeft size={14} />
              </button>
              <button aria-label="前进" disabled={!isHistoryForwardAvailable} onClick={() => navigateHistory(1)} type="button">
                <ChevronRight size={14} />
              </button>
            </div>
          ) : null}
        </div>
        <div className="window-controls">
          <button aria-label="最小化" onClick={() => void getCurrentWindow().minimize()} type="button">
            <Minus size={14} />
          </button>
          <button aria-label="关闭" className="window-close" onClick={() => void getCurrentWindow().close()} type="button">
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="app-workspace">
        <aside className={`sidebar ${sidebarCollapsed ? "collapsed" : ""}`} aria-label="主导航">
          <div className="sidebar-actions">
            <div className="history-controls" aria-label="浏览历史">
              <button aria-label="后退" disabled={!isHistoryBackAvailable} onClick={() => navigateHistory(-1)} type="button">
                <ChevronLeft size={14} />
              </button>
              <button aria-label="前进" disabled={!isHistoryForwardAvailable} onClick={() => navigateHistory(1)} type="button">
                <ChevronRight size={14} />
              </button>
            </div>
            <button
              aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
              className="collapse-button"
              onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
              type="button"
            >
              {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>
          </div>

          <nav className="primary-nav">
            <button
              className={`nav-item ${view === "home" ? "active" : ""}`}
              onClick={() => navigate({ view: "home" })}
              title="首页"
              type="button"
            >
              <Home size={15} />
              <span>首页</span>
            </button>
            {tools.map((tool) => {
              const Icon = toolIcons[tool.id as keyof typeof toolIcons] ?? Wrench;
              const isActive = view === "tool" && activeTool?.id === tool.id;
              return (
                <div
                  aria-current={isActive ? "page" : undefined}
                  aria-disabled={!tool.enabled}
                  className={`tool-nav-item ${isActive ? "active" : ""} ${tool.enabled ? "" : "disabled"}`}
                  key={tool.id}
                  onClick={() => openTool(tool)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openTool(tool);
                    }
                  }}
                  role="button"
                  tabIndex={tool.enabled ? 0 : -1}
                  title={tool.name}
                >
                  <Icon size={15} />
                  <span>{tool.name}</span>
                  <button
                    aria-label={`${tool.enabled ? "禁用" : "启用"}${tool.name}`}
                    className={`switch ${tool.enabled ? "on" : ""}`}
                    disabled={busyToolId === tool.id || !tool.implemented}
                    onClick={(event) => {
                      event.stopPropagation();
                      void setToolEnabled(tool, !tool.enabled);
                    }}
                    type="button"
                  >
                    <span />
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="sidebar-footer">
            <button
              className={`nav-item ${view === "settings" ? "active" : ""}`}
              onClick={() => openSettingsTab("general")}
              title="设置"
              type="button"
            >
              <Settings size={15} />
              <span>设置</span>
            </button>
          </div>
        </aside>

        <main
          className={`content ${view === "settings" ? "settings-content" : ""} ${contentScrolled ? "scrolled" : ""}`}
          onScroll={(event) => setContentScrolled(event.currentTarget.scrollTop > 42)}
        >
          {view === "home" ? (
            <div className="page-enter" key="home">
              <header className="page-header home-header">
                <div>
                  <h1>轻量化工具集</h1>
                </div>
              </header>

              {error ? <div className="error-banner">{error}</div> : null}

              <section className="tool-grid" aria-label="已注册工具">
                {tools.map((tool) => {
                  const Icon = toolIcons[tool.id as keyof typeof toolIcons] ?? Wrench;
                  const badge = !tool.implemented ? "待实现" : tool.enabled ? null : "已禁用";
                  return (
                    <button className={`tool-card ${tool.enabled ? "" : "disabled"}`} disabled={!tool.enabled} key={tool.id} onClick={() => openTool(tool)} type="button">
                      {badge ? <span className="tool-card-badge">{badge}</span> : null}
                      <div className="tool-card-heading">
                        <div className="tool-icon"><Icon size={19} /></div>
                        <h2>{tool.name}</h2>
                      </div>
                      <p>{tool.description}</p>
                    </button>
                  );
                })}
              </section>

              <section className="status-strip" aria-label="基础服务状态">
                <div><Gauge size={14} /><span>{snapshot?.runtimeError ? "基础服务启动异常" : snapshot?.runtimeReady ? "基础服务运行中" : "基础服务启动中"}</span></div>
                <p>冷启动 {snapshot?.coldStartMs ?? "--"} ms</p>
                <p>{tools.filter((tool) => tool.workerRunning).length}/{tools.length} 个工具运行中</p>
              </section>
            </div>
          ) : view === "settings" && settings ? (
            <div className="page-enter" key="settings">
              <SettingsView
                appHotkeys={snapshot?.appHotkeys ?? []}
                coldStartupMs={snapshot?.coldStartMs ?? 0}
                devBuild={Boolean(snapshot?.devBuild)}
                initialTab={settingsInitialTab}
                settings={settings}
                setAutoStartEnabled={setAutoStartEnabled}
                setSnapshot={setSnapshot}
                tools={tools}
                updateChecker={updateChecker}
                updateSettings={updateSettings}
              />
            </div>
          ) : activeTool ? (
            <div className="page-enter" key={activeTool.id}><ToolPage appHotkeys={snapshot?.appHotkeys ?? []} pushAppToast={pushAppToast} settings={settings} setSnapshot={setSnapshot} tool={activeTool} tools={tools} updateSettings={updateSettings} /></div>
          ) : null}
        </main>
      </div>
      {updateChecker.updateNotice ? (
        <UpdateNoticeDialog
          closing={updateChecker.updateNoticeClosing}
          notice={updateChecker.updateNotice}
          onClose={updateChecker.closeUpdateNotice}
          onOpenDownload={() => {
            void openUrl(updateChecker.updateNotice?.downloadUrl ?? updateChecker.updateNotice?.releaseUrl ?? GITHUB_URL);
            updateChecker.closeUpdateNotice();
          }}
          onOpenRelease={() => {
            void openUrl(updateChecker.updateNotice?.releaseUrl ?? GITHUB_URL);
            updateChecker.closeUpdateNotice();
          }}
          onRetry={() => {
            updateChecker.closeUpdateNotice();
            window.setTimeout(() => void updateChecker.checkUpdates(), 180);
          }}
        />
      ) : null}
      {appToast ? createPortal(<div className="app-toast" key={appToast.id}>{appToast.text}</div>, document.body) : null}
    </div>
  );
}

function DebugLogPanel() {
  const [logs, setLogs] = useState<DebugLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [levelFilter, setLevelFilter] = useState("all");
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [expandedLogGroups, setExpandedLogGroups] = useState<Set<string>>(() => new Set());
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const { pushToast, toast: currentToast } = useToastQueue();

  const filteredLogs = useMemo(
    () => levelFilter === "all" ? logs : logs.filter((entry) => entry.level === levelFilter),
    [levelFilter, logs],
  );
  const selectedLevelLabel = useMemo(() => {
    for (const group of LOG_LEVEL_OPTIONS) {
      const option = group.options.find((item) => item.value === levelFilter);
      if (option) {
        return option.label;
      }
    }
    return "All";
  }, [levelFilter]);

  const loadLogs = useCallback(async () => {
    try {
      setLogs(await invoke<DebugLogEntry[]>("get_debug_logs"));
      setError(null);
    } catch (reason) {
      setError(String(reason));
    }
  }, []);

  useEffect(() => {
    void loadLogs();
    const interval = window.setInterval(() => void loadLogs(), 1500);
    return () => window.clearInterval(interval);
  }, [loadLogs]);

  useLayoutEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    terminal.scrollTo({ top: terminal.scrollHeight, behavior: "smooth" });
  }, [filteredLogs.length, levelFilter]);

  async function clearLogs() {
    try {
      await invoke("clear_debug_logs");
      setLogs([]);
      setError(null);
    } catch (reason) {
      setError(String(reason));
    }
  }

  async function copyFilteredLogs() {
    const text = filteredLogs
      .map((entry) => `${formatLogTime(entry.timestampMs)} [${entry.level}] ${entry.message}`)
      .join("\n");
    if (!text) {
      pushToast("当前筛选无日志");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`已复制 ${filteredLogs.length} 条日志`);
    } catch (reason) {
      setError(`复制失败：${String(reason)}`);
    }
  }

  function toggleFilterMenu() {
    setFilterMenuOpen((open) => {
      if (!open) {
        setExpandedLogGroups(new Set());
      }
      return !open;
    });
  }

  function toggleLogGroup(label: string) {
    setExpandedLogGroups((current) => {
      const next = new Set(current);
      if (next.has(label)) {
        next.delete(label);
      } else {
        next.add(label);
      }
      return next;
    });
  }

  function selectLogLevel(value: string) {
    setLevelFilter(value);
    setFilterMenuOpen(false);
  }

  function handleFilterMenuBlur(event: FocusEvent<HTMLDivElement>) {
    const nextFocus = event.relatedTarget;
    if (nextFocus instanceof Node && event.currentTarget.contains(nextFocus)) {
      return;
    }
    setFilterMenuOpen(false);
  }

  return (
    <div className="settings-section page-enter">
      <div className="log-heading">
        <div>
          <h2>控制台日志</h2>
          <p>保留最近 300 条主进程与页面日志</p>
        </div>
        <div className="log-actions">
          <div className="log-filter-menu" onBlur={handleFilterMenuBlur}>
            <button
              aria-expanded={filterMenuOpen}
              aria-haspopup="menu"
              className="secondary-action log-filter-trigger"
              onClick={toggleFilterMenu}
              type="button"
            >
              <span>{selectedLevelLabel}</span>
              <ChevronRight className={filterMenuOpen ? "log-filter-trigger-icon open" : "log-filter-trigger-icon"} size={13} />
            </button>
            {filterMenuOpen ? (
              <div className="log-filter-popover" role="menu">
                {LOG_LEVEL_OPTIONS.map((group) => {
                  const expanded = expandedLogGroups.has(group.label);
                  return (
                    <div className="log-filter-group" key={group.label}>
                      <button
                        aria-expanded={expanded}
                        className="log-filter-group-button"
                        onClick={() => toggleLogGroup(group.label)}
                        type="button"
                      >
                        <ChevronRight className={expanded ? "log-filter-group-icon open" : "log-filter-group-icon"} size={12} />
                        <span>{group.label}</span>
                      </button>
                      {expanded ? (
                        <div className="log-filter-options">
                          {group.options.map((option) => (
                            <button
                              className={option.value === levelFilter ? "log-filter-option active" : "log-filter-option"}
                              key={option.value}
                              onClick={() => selectLogLevel(option.value)}
                              aria-checked={option.value === levelFilter}
                              role="menuitemradio"
                              type="button"
                            >
                              <span>{option.label}</span>
                              {option.value === levelFilter ? <Check size={12} /> : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
          <button className="secondary-action icon-text-action" onClick={() => void copyFilteredLogs()} type="button"><Copy size={13} />复制</button>
          <button className="secondary-action icon-text-action" onClick={() => void loadLogs()} type="button"><RefreshCw size={13} />刷新</button>
          <button className="secondary-action icon-text-action" onClick={() => void clearLogs()} type="button"><Trash2 size={13} />清空</button>
        </div>
      </div>
      {error ? <div className="error-banner">{error}</div> : null}
      <div className="terminal-panel" aria-label="终端日志输出" ref={terminalRef}>
        {filteredLogs.length ? filteredLogs.map((entry, index) => (
          <div className="terminal-line" key={`${entry.timestampMs}-${index}`}>
            <span className="terminal-prefix">
              <span className="terminal-time">{formatLogTime(entry.timestampMs)}</span>
              <span className={`terminal-level ${entry.level}`}>[{entry.level}]</span>
            </span>
            <span className="terminal-message">{entry.message}</span>
          </div>
        )) : (
          <div className="terminal-line muted">{logs.length ? "当前类型暂无日志" : "暂无日志输出"}</div>
        )}
      </div>
      {currentToast ? createPortal(<div className="app-toast" key={currentToast.id}>{currentToast.text}</div>, document.body) : null}
    </div>
  );
}

function ShortcutTipToolPage({ tool }: { tool: Tool }) {
  const [snapshot, setSnapshot] = useState<ShortcutTipSnapshot | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [appearanceClosing, setAppearanceClosing] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetConfirmClosing, setResetConfirmClosing] = useState(false);
  const [draft, setDraft] = useState<ShortcutTipDraft | null>(null);
  const [tab, setTab] = useState<"preset" | "custom">("preset");
  const [sortRule, setSortRule] = useState<ShortcutTipSortRule>(() => {
    const stored = window.localStorage.getItem("shortcut-tip-sort");
    return stored === "name" || stored === "created" || stored === "count" ? stored : "created";
  });
  const [sortDesc, setSortDesc] = useState(() => window.localStorage.getItem("shortcut-tip-sort-desc") === "1");
  const { pushToast } = useToastQueue();

  const refresh = useCallback(async () => {
    setSnapshot(await invoke<ShortcutTipSnapshot>("shortcut_tip_snapshot"));
  }, []);

  useEffect(() => {
    if (!tool.enabled) {
      setSnapshot(null);
      return;
    }
    void refresh().catch(() => {});
    // 提示次数由后端累加，页面打开期间定时刷新，让 tooltip 里的次数保持最新。
    const timer = window.setInterval(() => void refresh().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, [refresh, tool.enabled]);

  async function apply(pending: Promise<ShortcutTipSnapshot>, message: string) {
    try {
      setSnapshot(await pending);
      pushToast(message);
      return true;
    } catch (error) {
      pushToast(String(error));
      return false;
    }
  }

  function openResetConfirm() {
    setResetConfirmClosing(false);
    setResetConfirmOpen(true);
  }

  function closeResetConfirm() {
    if (resetConfirmClosing) {
      return;
    }
    setResetConfirmClosing(true);
    window.setTimeout(() => {
      setResetConfirmOpen(false);
      setResetConfirmClosing(false);
    }, 170);
  }

  async function resetAppearance() {
    closeResetConfirm();
    try {
      setSnapshot(
        await invoke<ShortcutTipSnapshot>("shortcut_tip_set_appearance", {
          appearance: SHORTCUT_TIP_APPEARANCE_DEFAULTS,
        }),
      );
      pushToast("提示外观已恢复默认");
    } catch (error) {
      pushToast(String(error));
    }
  }

  /// 预览一条示例提示：图标固定键盘，标题固定「示例提示」。
  async function previewAppearance() {
    if (!snapshot) return;
    const current = snapshot.appearance;
    const theme =
      current.mode === "auto"
        ? document.documentElement.dataset.theme === "dark"
          ? "dark"
          : "light"
        : current.mode;
    setPreviewBusy(true);
    try {
      await invoke("native_tip_show", {
        payload: {
          title: "示例提示",
          keys: "Ctrl+C",
          count: 1,
          theme,
          blurRadius: theme === "dark" ? current.darkBlur : current.lightBlur,
          tintAlpha: theme === "dark" ? current.darkTint : current.lightTint,
          animation: current.animation,
          position: current.position,
          durationMs: current.durationMs,
          icon: "keyboard",
          chipBg: hexToNumber(theme === "dark" ? current.darkChipBg : current.lightChipBg),
          chipBorder: hexToNumber(
            theme === "dark" ? current.darkChipBorder : current.lightChipBorder,
          ),
          chipText: hexToNumber(theme === "dark" ? current.darkChipText : current.lightChipText),
        },
      });
    } catch (error) {
      pushToast(String(error));
    } finally {
      setPreviewBusy(false);
    }
  }

  function openAppearance() {
    setAppearanceClosing(false);
    setAppearanceOpen(true);
  }

  function closeAppearance() {
    if (appearanceClosing) {
      return;
    }
    // 与其它弹窗一致：先播放退场动画再卸载。
    setAppearanceClosing(true);
    window.setTimeout(() => {
      setAppearanceOpen(false);
      setAppearanceClosing(false);
    }, 170);
  }

  /// 外观参数存后端设置（快捷键触发的提示由后端直接绘制，必须持久化在设置里）。
  async function applyAppearance(next: ShortcutTipAppearance) {
    try {
      setSnapshot(await invoke<ShortcutTipSnapshot>("shortcut_tip_set_appearance", { appearance: next }));
    } catch (error) {
      pushToast(String(error));
    }
  }

  async function saveDraft() {
    if (!draft) {
      return false;
    }
    if (!draft.keys) {
      pushToast("请先按下要提示的快捷键");
      return false;
    }
    if (!draft.label.trim()) {
      pushToast("请填写提示文案");
      return false;
    }
    const ok = await apply(
      invoke<ShortcutTipSnapshot>("shortcut_tip_upsert", {
        entry: {
          id: draft.id ?? null,
          keys: draft.keys,
          label: draft.label.trim(),
          enabled: true,
        },
      }),
      "快捷键提示已保存",
    );
    if (ok) {
      setTab(draft.preset ? "preset" : "custom");
      setDraft(null);
    }
    return ok;
  }

  async function toggleEntry(entry: ShortcutTipEntry) {
    await apply(
      invoke<ShortcutTipSnapshot>("shortcut_tip_upsert", {
        entry: { id: entry.id, keys: entry.keys, label: entry.label, enabled: !entry.enabled },
      }),
      entry.enabled ? "已关闭该提示" : "已开启该提示",
    );
  }

  async function removeEntry(entry: ShortcutTipEntry) {
    await apply(invoke<ShortcutTipSnapshot>("shortcut_tip_delete", { id: entry.id }), "已删除该提示");
  }

  async function restorePresets() {
    await apply(invoke<ShortcutTipSnapshot>("shortcut_tip_restore_presets"), "已恢复常用预设");
  }

  const tips = snapshot?.tips ?? [];
  const presetTips = tips.filter((tip) => tip.preset);
  const customTips = tips.filter((tip) => !tip.preset);
  const visibleTips = tab === "preset" ? presetTips : customTips;
  const sortOptions: Array<SegmentedOption<ShortcutTipSortRule>> = [
    { label: "名称", value: "name" },
    ...(tab === "custom" ? [{ label: "创建时间", value: "created" as const }] : []),
    { label: "提示次数", value: "count" },
  ];
  const effectiveRule: ShortcutTipSortRule = sortOptions.some((option) => option.value === sortRule) ? sortRule : "name";
  const sortedTips = [...visibleTips].sort((left, right) => {
    const compared =
      effectiveRule === "name"
        ? left.label.localeCompare(right.label, "zh-Hans-CN")
        : effectiveRule === "created"
          ? left.createdAt - right.createdAt
          : left.triggeredCount - right.triggeredCount;
    return sortDesc ? -compared : compared;
  });

  useEffect(() => {
    window.localStorage.setItem("shortcut-tip-sort", sortRule);
    window.localStorage.setItem("shortcut-tip-sort-desc", sortDesc ? "1" : "0");
  }, [sortRule, sortDesc]);

  return (
    <section className="tool-page shortcut-tip-page">
      <header className="window-pinner-header">
        <div className="window-pinner-heading">
          <span className="window-pinner-title-icon"><ShortcutTipIcon size={18} /></span>
          <div>
            <h1>快捷键提示</h1>
            <p>按下自己配置的快捷键时，在任务栏上方浮窗提示本次按键。</p>
          </div>
        </div>
        <div className="shortcut-tip-header-actions">
          <div className="window-pinner-count"><strong>{tips.filter((tip) => tip.enabled).length}</strong><span>/ {tips.length}</span></div>
          <button
            className="secondary-action"
            disabled={!snapshot}
            onClick={openAppearance}
            type="button"
          >
            <Settings size={14} />设置
          </button>
        </div>
      </header>

      {appearanceOpen && snapshot
        ? createPortal(
            <div
              className={`dialog-backdrop ${appearanceClosing ? "closing" : ""}`}
              onMouseDown={closeAppearance}
              role="presentation"
            >
              <section
                aria-modal="true"
                aria-labelledby="shortcut-tip-appearance-title"
                className={`update-dialog shortcut-tip-appearance-dialog ${appearanceClosing ? "closing" : ""}`}
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
              >
                <header className="update-dialog-header">
                  <div className="update-dialog-icon"><Settings size={16} /></div>
                  <div>
                    <h2 id="shortcut-tip-appearance-title">提示外观</h2>
                    <p>主题、动画、停留时间与磨砂参数</p>
                  </div>
                  <button aria-label="关闭" className="dialog-close-button" onClick={closeAppearance} type="button">
                    <X size={18} />
                  </button>
                </header>
                <div className="shortcut-tip-dialog-body">
                  <ShortcutTipAppearancePanel
                    appearance={snapshot.appearance}
                    disabled={!tool.enabled}
                    onChange={applyAppearance}
                  />
                </div>
                <footer className="update-dialog-actions shortcut-tip-appearance-actions">
                  <button
                    className="secondary-action shortcut-tip-reset"
                    disabled={previewBusy}
                    onClick={openResetConfirm}
                    type="button"
                  >
                    恢复默认配置
                  </button>
                  <button
                    className="secondary-action"
                    disabled={previewBusy}
                    onClick={() => void previewAppearance()}
                    type="button"
                  >
                    预览提示
                  </button>
                  <button className="primary-action" onClick={closeAppearance} type="button">完成</button>
                </footer>
              </section>
            </div>,
            document.body,
          )
        : null}

      {resetConfirmOpen
        ? createPortal(
            <div
              className={`dialog-backdrop ${resetConfirmClosing ? "closing" : ""}`}
              onMouseDown={closeResetConfirm}
              role="presentation"
            >
              <section
                aria-modal="true"
                className={`update-dialog shortcut-tip-dialog ${resetConfirmClosing ? "closing" : ""}`}
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
              >
                <header className="update-dialog-header">
                  <div className="update-dialog-icon"><Settings size={16} /></div>
                  <div>
                    <h2>恢复默认配置</h2>
                    <p>主题、动画、停留时间、磨砂与键帽配色、位置都会回到内置默认值。</p>
                  </div>
                  <button aria-label="关闭" className="dialog-close-button" onClick={closeResetConfirm} type="button">
                    <X size={18} />
                  </button>
                </header>
                <footer className="update-dialog-actions">
                  <button className="secondary-action" onClick={closeResetConfirm} type="button">取消</button>
                  <button className="primary-action" onClick={() => void resetAppearance()} type="button">恢复默认</button>
                </footer>
              </section>
            </div>,
            document.body,
          )
        : null}

      {!tool.enabled ? (
        <div className="shortcut-tip-disabled">工具已停用，启用后才能收到快捷键提示。</div>
      ) : (
        <>
          <div className="shortcut-tip-toolbar">
            <SegmentedControl
              ariaLabel="提示分组"
              onChange={(value) => setTab(value)}
              options={[
                { label: "预设", value: "preset" },
                { label: "自定义", value: "custom" },
              ]}
              value={tab}
            />
            <button className="primary-action" onClick={() => setDraft({ keys: "", label: "", preset: false })} type="button">
              <Plus size={14} />新增提示
            </button>
            <button className="secondary-action" onClick={() => void restorePresets()} type="button">
              <RotateCcw size={13} />恢复常用预设
            </button>
          </div>

          <div className="shortcut-tip-list">
            <div className="shortcut-tip-list-header">
              <span>{tab === "preset" ? "常用预设" : "自定义提示"}</span>
              <div className="shortcut-tip-sort">
                <select
                  aria-label="排序规则"
                  onChange={(event) => setSortRule(event.currentTarget.value as ShortcutTipSortRule)}
                  value={effectiveRule}
                >
                  {sortOptions.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <button
                  aria-label={sortDesc ? "改为升序" : "改为降序"}
                  className={sortDesc ? "desc" : ""}
                  onClick={() => setSortDesc((value) => !value)}
                  title={sortDesc ? "降序" : "升序"}
                  type="button"
                >
                  {sortDesc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                </button>
                <span className="shortcut-tip-count">{visibleTips.length} 项</span>
              </div>
            </div>
            <div className="shortcut-tip-list-body">
              {sortedTips.length ? sortedTips.map((tip) => (
                <article
                  key={tip.id}
                  className={`shortcut-tip-row ${tip.enabled && tip.available ? "" : "shortcut-tip-row-off"}`}
                  title={tip.available ? `已提示 ${tip.triggeredCount} 次` : "对应工具已停用，暂不触发"}
                >
                  <kbd className="shortcut-tip-keys">{tip.keys ? formatShortcutTipKeys(tip.keys) : "未设置"}</kbd>
                  <span className="shortcut-tip-label">
                    {tip.label}
                    {tip.available ? null : <em className="shortcut-tip-row-tag">工具已停用</em>}
                  </span>
                  <div className="shortcut-tip-row-actions">
                    <button
                      aria-label="编辑"
                      title="编辑文案"
                      onClick={() => setDraft({ id: tip.id, keys: tip.keys, label: tip.label, preset: tip.preset })}
                      type="button"
                    >
                      <Pencil size={14} />
                    </button>
                    {tip.preset ? null : (
                      <button aria-label="删除" title="删除" onClick={() => void removeEntry(tip)} type="button"><X size={14} /></button>
                    )}
                  </div>
                  <button
                    aria-label={tip.enabled ? "关闭该提示" : "开启该提示"}
                    className={`switch ${tip.enabled ? "on" : ""}`}
                    disabled={!tip.available}
                    onClick={() => void toggleEntry(tip)}
                    type="button"
                  >
                    <span />
                  </button>
                </article>
              )) : (
                <div className="shortcut-tip-empty">
                  <ShortcutTipIcon size={30} />
                  <strong>{tab === "preset" ? "暂无预设提示" : "暂未添加自定义提示"}</strong>
                  <span>{tab === "preset" ? "可以点「恢复常用预设」重新生成" : "点「新增提示」添加一条"}</span>
                </div>
              )}
            </div>
          </div>
        </>
      )}
      {draft ? (
        <ShortcutTipEditorDialog
          draft={draft}
          onCancel={() => setDraft(null)}
          onChange={setDraft}
          onSave={saveDraft}
        />
      ) : null}
    </section>
  );
}

/// 提示键外显：鼠标侧键用中文（与快捷键设置一致），其余沿用统一格式化。
function formatShortcutTipKeys(keys: string) {
  const mapped = keys
    .split("+")
    .map((part) => {
      switch (part.trim().toUpperCase()) {
        case "MOUSE4":
          return "鼠标侧键1";
        case "MOUSE5":
          return "鼠标侧键2";
        default:
          return part;
      }
    })
    .join("+");
  return formatHotkeyForDisplay(mapped);
}

function ShortcutTipEditorDialog({
  draft,
  onCancel,
  onChange,
  onSave,
}: {
  draft: ShortcutTipDraft;
  onCancel: () => void;
  onChange: (draft: ShortcutTipDraft | null) => void;
  onSave: () => Promise<boolean>;
}) {
  const [capturing, setCapturing] = useState(false);
  const [closing, setClosing] = useState(false);
  const captureRef = useRef<HTMLDivElement | null>(null);
  const capturingRef = useRef(false);
  const draftRef = useRef(draft);
  const onChangeRef = useRef(onChange);
  const locked = draft.preset;

  useEffect(() => {
    draftRef.current = draft;
    onChangeRef.current = onChange;
  }, [draft, onChange]);

  // 录制期间由后端钩子接管按键（含 Win 键与鼠标侧键），回填草稿。
  // 提示不给用户选类型：按录到的键形态自动区分组合键/单键/侧键。
  useEffect(() => {
    let dispose: (() => void) | undefined;
    void listen<string>("shortcut-tip-captured", ({ payload }) => {
      const current = draftRef.current;
      if (!current || current.preset) {
        return;
      }
      onChangeRef.current({ ...current, keys: payload });
    }).then((unlisten) => {
      dispose = unlisten;
    });
    return () => dispose?.();
  }, []);

  // 录制只跟录制框的焦点绑定：聚焦才接管按键，失焦立刻恢复，
  // 否则在下方文案框打字也会被当成录制内容回填。
  const startCapture = useCallback(() => {
    if (capturingRef.current) {
      return;
    }
    capturingRef.current = true;
    setCapturing(true);
    void invoke("shortcut_tip_begin_capture").catch(() => {});
    void invoke("suspend_tool_hotkeys").catch(() => {});
  }, []);

  const stopCapture = useCallback(() => {
    if (!capturingRef.current) {
      return;
    }
    capturingRef.current = false;
    setCapturing(false);
    void invoke("shortcut_tip_end_capture").catch(() => {});
    void invoke("resume_tool_hotkeys").catch(() => {});
  }, []);

  useEffect(() => {
    if (locked) {
      return;
    }
    const node = captureRef.current;
    node?.focus();
    if (node && document.activeElement === node) {
      // 程序聚焦不一定触发 onFocus 的视觉更新，这里显式同步一次录制状态。
      startCapture();
    }
    return () => stopCapture();
  }, [locked, startCapture, stopCapture]);

  function finish(action: () => void) {
    if (closing) {
      return;
    }
    setClosing(true);
    window.setTimeout(action, 170);
  }

  function handleSave() {
    if (closing) {
      return;
    }
    setClosing(true);
    window.setTimeout(() => {
      void onSave().then((saved) => {
        // 保存失败（校验或后端拒绝）时把弹窗恢复，避免退场遮罩卡住界面。
        if (!saved) {
          setClosing(false);
        }
      });
    }, 170);
  }

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(onCancel);
      }
    }
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  });

  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={() => finish(onCancel)}>
      <section
        aria-label={draft.id ? "编辑快捷键提示" : "新增快捷键提示"}
        aria-modal="true"
        className={`update-dialog shortcut-tip-dialog ${closing ? "closing" : ""}`}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><ShortcutTipIcon size={16} /></div>
          <div>
            <h2>{draft.id ? "编辑提示" : "新增提示"}</h2>
            <p>{locked ? "预设提示的快捷键固定，只能修改文案。" : "按下要提示的快捷键，再填写浮窗文案。"}</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={() => finish(onCancel)} type="button"><X size={13} /></button>
        </header>
        <div className="shortcut-tip-dialog-body">
          {locked ? (
            <div className="shortcut-tip-locked-keys">{formatShortcutTipKeys(draft.keys)}</div>
          ) : (
            <div
              aria-label="快捷键录入"
              className={`shortcut-tip-capture ${capturing ? "active" : ""}`}
              onBlur={stopCapture}
              onFocus={startCapture}
              onKeyDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const chord = chordFromEvent(event.nativeEvent);
                if (chord) {
                  onChange({ ...draft, keys: chord });
                }
              }}
              ref={captureRef}
              role="textbox"
              tabIndex={0}
            >
              {draft.keys ? formatShortcutTipKeys(draft.keys) : (capturing ? "按下快捷键…" : "点击后按下快捷键")}
            </div>
          )}
          <input
            className="shortcut-tip-label-input"
            maxLength={24}
            onChange={(event) => onChange({ ...draft, label: event.currentTarget.value })}
            placeholder="浮窗文案，例如：复制"
            value={draft.label}
          />
        </div>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={() => finish(onCancel)} type="button">取消</button>
          <button className="primary-action" onClick={handleSave} type="button">保存</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function formatLogTime(timestampMs: number) {
  return new Date(timestampMs).toLocaleTimeString("zh-CN", { hour12: false });
}

/// 定位滑块需要的屏幕/窗口度量（物理像素），由后端 `native_tip_metrics` 提供。
type NativeTipMetrics = {
  workLeft: number;
  workTop: number;
  workRight: number;
  workBottom: number;
  windowWidth: number;
  windowHeight: number;
  defaultX: number;
  defaultY: number;
};

/// 提示外观的内置默认值（与后端 `ShortcutTipAppearance::default()` 保持一致）。
const SHORTCUT_TIP_APPEARANCE_DEFAULTS: ShortcutTipAppearance = {
  mode: "auto",
  animation: "fade",
  durationMs: 2000,
  lightBlur: 4,
  lightTint: 0.92,
  darkBlur: 4,
  darkTint: 0.78,
  lightChipBg: "#E3E6EF",
  lightChipBorder: "#A8B3C9",
  lightChipText: "#303E58",
  darkChipBg: "#404044",
  darkChipBorder: "#757578",
  darkChipText: "#D6E0F0",
  position: null,
};

/// `#RRGGBB` → 0xRRGGBB（原生浮窗的键帽配色参数）。
function hexToNumber(value: string) {
  const hex = value.replace("#", "").trim();
  const parsed = Number.parseInt(hex, 16);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/// 快捷键提示的外观设置：提示浮窗由原生实现（`native_tip`）绘制，参数存后端设置。
function ShortcutTipAppearancePanel({
  appearance,
  onChange,
  disabled,
}: {
  appearance: ShortcutTipAppearance;
  onChange: (next: ShortcutTipAppearance) => Promise<void>;
  disabled: boolean;
}) {
  const [positioning, setPositioning] = useState(false);
  const positioningRef = useRef(false);
  const [metrics, setMetrics] = useState<NativeTipMetrics | null>(null);
  const [busy, setBusy] = useState(false);

  // 打开设置就先取一次屏幕度量：否则未进过「编辑」时 X/Y 滑块只能显示 0,0。
  useEffect(() => {
    let cancelled = false;
    void invoke<NativeTipMetrics>("native_tip_metrics")
      .then((next) => {
        if (!cancelled) {
          setMetrics(next);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const { pushToast } = useToastQueue();

  // 拖动滑块要跟手：界面用本地草稿即时更新，写设置去抖后再提交。
  const [draft, setDraft] = useState(appearance);
  const draftRef = useRef(appearance);
  const commitTimer = useRef<number | null>(null);
  // 本地还有未提交的编辑时，别让外部快照把当前值覆盖回去（会表现为滑块/分段"抽动回退"）。
  const pendingRef = useRef(false);
  useEffect(() => {
    if (pendingRef.current) return;
    draftRef.current = appearance;
    setDraft(appearance);
  }, [appearance]);

  // 只展示当前实际生效的那套磨砂参数（跟随软件时按当前 UI 主题）。
  const activeTheme: "light" | "dark" =
    draft.mode === "auto"
      ? document.documentElement.dataset.theme === "dark"
        ? "dark"
        : "light"
      : draft.mode;

  const themeNow = (): "light" | "dark" =>
    draft.mode === "auto"
      ? document.documentElement.dataset.theme === "dark"
        ? "dark"
        : "light"
      : draft.mode;

  function patch(next: Partial<ShortcutTipAppearance>) {
    const merged = { ...draftRef.current, ...next };
    draftRef.current = merged;
    pendingRef.current = true;
    setDraft(merged);
    if (commitTimer.current !== null) {
      window.clearTimeout(commitTimer.current);
    }
    commitTimer.current = window.setTimeout(() => {
      commitTimer.current = null;
      void Promise.resolve(onChange(draftRef.current)).finally(() => {
        pendingRef.current = false;
      });
    }, 180);
  }

  useEffect(() => () => {
    if (commitTimer.current !== null) {
      window.clearTimeout(commitTimer.current);
      void onChange(draftRef.current);
    }
  }, []);


  function payloadFor(position: [number, number] | null, persistent: boolean) {
    const theme = themeNow();
    return {
      title: "示例提示",
      keys: "Ctrl+C",
      count: 1,
      theme,
      blurRadius: theme === "dark" ? draft.darkBlur : draft.lightBlur,
      tintAlpha: theme === "dark" ? draft.darkTint : draft.lightTint,
      animation: draft.animation,
      position,
      persistent,
      preview: persistent,
      durationMs: draft.durationMs,
      chipBg: hexToNumber(theme === "dark" ? draft.darkChipBg : draft.lightChipBg),
      chipBorder: hexToNumber(theme === "dark" ? draft.darkChipBorder : draft.lightChipBorder),
      chipText: hexToNumber(theme === "dark" ? draft.darkChipText : draft.lightChipText),
    };
  }

  async function enterPositioning() {
    setBusy(true);
    try {
      const next = await invoke<NativeTipMetrics>("native_tip_metrics");
      setMetrics(next);
      const position = draft.position ?? [next.defaultX, next.defaultY];
      setPositioning(true);
      // 进入定位态不写死坐标：只有真的拖动滑块（moveTo）时才保存固定位置，
      // 这样换显示器后仍能自动跟随"默认位置"而不是被旧坐标带偏。
      await invoke("native_tip_hide");
      await invoke("native_tip_set_positioning", { active: true });
      await invoke("native_tip_show", { payload: payloadFor(position, true) });
    } catch (error) {
      pushToast(String(error));
      setPositioning(false);
    } finally {
      setBusy(false);
    }
  }

  // 只在确实处于定位态时注册清理：退出定位或离开页面时收起窗口并解除压制。
  useEffect(() => {
    if (!positioning) return;
    positioningRef.current = true;
    return () => {
      positioningRef.current = false;
      void invoke("native_tip_set_positioning", { active: false }).catch(() => {});
      void invoke("native_tip_hide").catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positioning]);

  /// 位置「重置」：清回"跟随默认位置"，不要写死成固定坐标（否则换显示器会偏）。
  async function resetPosition() {
    patch({ position: null });
    if (!positioningRef.current)
      return;
    try {
      await invoke("native_tip_show", { payload: payloadFor(null, true) });
    } catch (error) {
      pushToast(String(error));
    }
  }

  async function moveTo(position: [number, number] | null) {
    patch({ position });
    if (!positioningRef.current) return;
    try {
      await invoke("native_tip_show", { payload: payloadFor(position, true) });
    } catch (error) {
      pushToast(String(error));
    }
  }

  const maxX = metrics ? Math.max(metrics.workLeft, metrics.workRight - metrics.windowWidth) : 1920;
  const minX = metrics ? metrics.workLeft : 0;
  const maxY = metrics ? Math.max(metrics.workTop, metrics.workBottom - metrics.windowHeight) : 1080;
  const minY = metrics ? metrics.workTop : 0;
  const posX = draft.position?.[0] ?? metrics?.defaultX ?? 0;
  const posY = draft.position?.[1] ?? metrics?.defaultY ?? 0;

  return (
    <>
      <div className="native-tip-stack">
        <div className="native-tip-field-row">
          <div className="native-tip-field">
            <span className="native-tip-field-label">主题</span>
            <SegmentedControl
              ariaLabel="提示主题"
              onChange={(value) => patch({ mode: value })}
              options={[
                { label: "跟随软件", value: "auto" },
                { label: "浅色", value: "light" },
                { label: "暗色", value: "dark" },
              ]}
              value={draft.mode}
            />
          </div>
          <div className="native-tip-field">
            <span className="native-tip-field-label">动画</span>
            <SegmentedControl
              ariaLabel="提示动画"
              onChange={(value) => patch({ animation: value })}
              options={[
                { label: "淡入淡出", value: "fade" },
                { label: "上滑", value: "slide_up" },
                { label: "下滑", value: "slide_down" },
              ]}
              value={draft.animation}
            />
          </div>
        </div>
      </div>

      <div className="native-tip-params">
        <div className="native-tip-field-row">
          <div className="native-tip-field">
            <span className="native-tip-field-label">停留时间 {(draft.durationMs / 1000).toFixed(1)}s</span>
            <input
              className="native-tip-range"
              max={10}
              min={0.8}
              onChange={(event) => {
                const seconds = Number(event.currentTarget.value);
                patch({ durationMs: Math.round(seconds * 1000) });
              }}
              step={0.2}
              type="range"
              value={draft.durationMs / 1000}
            />
          </div>
          <div className="native-tip-field">
            <span className="native-tip-field-label">
              {activeTheme === "light" ? "浅色" : "暗色"}模糊{" "}
              {activeTheme === "light" ? draft.lightBlur : draft.darkBlur}px
            </span>
            <input
              className="native-tip-range"
              max={12}
              min={0}
              onChange={(event) => {
                const blur = Number(event.currentTarget.value);
                patch(activeTheme === "light" ? { lightBlur: blur } : { darkBlur: blur });
              }}
              step={1}
              type="range"
              value={activeTheme === "light" ? draft.lightBlur : draft.darkBlur}
            />
          </div>
        </div>
        <div className="native-tip-field-row">
          <div className="native-tip-field">
            <span className="native-tip-field-label">
              {activeTheme === "light" ? "浅色" : "暗色"}不透明度{" "}
              {(activeTheme === "light" ? draft.lightTint : draft.darkTint).toFixed(2)}
            </span>
            <input
              className="native-tip-range"
              max={1}
              min={0.4}
              onChange={(event) => {
                const tint = Number(event.currentTarget.value);
                patch(activeTheme === "light" ? { lightTint: tint } : { darkTint: tint });
              }}
              step={0.02}
              type="range"
              value={activeTheme === "light" ? draft.lightTint : draft.darkTint}
            />
          </div>
        </div>
        <div className="native-tip-chip-colors">
          {([
            ["键帽底色", activeTheme === "light" ? "lightChipBg" : "darkChipBg"],
            ["键帽描边", activeTheme === "light" ? "lightChipBorder" : "darkChipBorder"],
            ["键帽文字", activeTheme === "light" ? "lightChipText" : "darkChipText"],
          ] as const).map(([label, key]) => (
            <div className="native-tip-field" key={key}>
              <span className="native-tip-field-label">{label}</span>
              <input
                className="native-tip-color"
                onChange={(event) => {
                  const value = event.currentTarget.value.toUpperCase();
                  patch({ [key]: value } as Partial<ShortcutTipAppearance>);
                }}
                type="color"
                value={draft[key]}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="native-tip-params native-tip-position-row">
        <span className="native-tip-label">
          位置：{draft.position ? `${draft.position[0]}, ${draft.position[1]}` : "默认（主屏底部居中）"}
        </span>
        <div className="native-tip-position-actions">
          {positioning ? (
            <button className="secondary-action" disabled={busy} onClick={() => setPositioning(false)} type="button">
              退出编辑
            </button>
          ) : (
            <button
              className="secondary-action"
              disabled={busy || disabled}
              onClick={() => void enterPositioning()}
              type="button"
            >
              编辑
            </button>
          )}
          {positioning ? (
            <button
              className="secondary-action"
              onClick={() => void resetPosition()}
              type="button"
            >
              重置
            </button>
          ) : null}
        </div>
      </div>

      <div className="native-tip-params">
        <div className="native-tip-field-row">
          <div className={`native-tip-field${positioning ? "" : " is-disabled"}`}>
            <span className="native-tip-field-label">X {Math.round(posX)}</span>
            <input
              className="native-tip-range"
              disabled={!positioning}
              max={maxX}
              min={minX}
              onChange={(event) => void moveTo([Math.round(Number(event.currentTarget.value)), Math.round(posY)])}
              step={1}
              type="range"
              value={posX}
            />
          </div>
          <div className={`native-tip-field${positioning ? "" : " is-disabled"}`}>
            <span className="native-tip-field-label">Y {Math.round(posY)}</span>
            <input
              className="native-tip-range"
              disabled={!positioning}
              max={maxY}
              min={minY}
              onChange={(event) => void moveTo([Math.round(posX), Math.round(Number(event.currentTarget.value))])}
              step={1}
              type="range"
              value={posY}
            />
          </div>
        </div>
      </div>

    </>
  );
}

function ToolPage({ appHotkeys, pushAppToast, settings, setSnapshot, tool, tools, updateSettings }: {
  appHotkeys: Tool[];
  pushAppToast: (text: string) => void;
  settings?: AppSettings;
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tool: Tool;
  tools: Tool[];
  updateSettings: (patch: SettingsPatch) => Promise<void>;
}) {
  if (tool.id === "screenshot") {
    return <ScreenshotToolPage appHotkeys={appHotkeys} settings={settings} setSnapshot={setSnapshot} tool={tool} tools={tools} updateSettings={updateSettings} />;
  }
  if (tool.id === "clipboard") {
    return <ClipboardToolPage appHotkeys={appHotkeys} setAppSnapshot={setSnapshot} tool={tool} tools={tools} />;
  }
  if (tool.id === "shortcut_tip") {
    return <ShortcutTipToolPage tool={tool} />;
  }
  if (tool.id === "app_usage") {
    return <AppUsageToolPage tool={tool} />;
  }
  if (tool.id === "key_usage") {
    return <KeyUsageToolPage tool={tool} />;
  }
  if (tool.id === "timer") {
    return <TimerToolPage tool={tool} />;
  }
  if (tool.id === "window_pinner") {
    return <WindowPinnerToolPage appHotkeys={appHotkeys} setAppSnapshot={setSnapshot} tool={tool} tools={tools} />;
  }
  if (tool.id === "lan_share") {
    return <LanShareToolPage pushAppToast={pushAppToast} tool={tool} />;
  }

  return (
    <section className="tool-page">
      <h1>{tool.name}</h1>
      <p>{tool.description}</p>
      <div className="tool-page-status">
        <span className={tool.workerRunning ? "state-running" : "state-stopped"}>{tool.workerRunning ? "后台 worker 已启动" : "后台 worker 已停止"}</span>
        {tool.supportsHotkey ? (
          <kbd>{tool.hotkey ? formatHotkeyForDisplay(tool.hotkey) : "未配置快捷键"}</kbd>
        ) : (
          <span className="state-stopped">无需快捷键</span>
        )}
      </div>
    </section>
  );
}




type LanShareDevice = {
  id: string;
  name: string;
  os: string;
  ip: string;
  port: number;
  lastSeenMs: number;
  note: string;
};

type LanTextMessage = {
  fromId: string;
  fromName: string;
  text: string;
  receivedAtMs: number;
};

type LanShareSnapshot = {
  running: boolean;
  selfId: string;
  selfName: string;
  localIps: string[];
  devices: LanShareDevice[];
  inbox: LanTextMessage[];
  transfer: LanTransferState | null;
  received: LanReceivedFile[];
  sent: LanSentRecord[];
  boundDeviceId: string | null;
  clipboardSync: boolean;
  pin: string;
  receivedDir: string;
  pendingPin: { deviceId: string; deviceName: string } | null;
  lastPinResult: string | null;
  screenshotShareMode: "off" | "auto" | "ask";
  error: string | null;
};

type LanShareEvent = {
  kind: string;
  fromName?: string;
  files?: string[];
  active?: boolean;
  direction?: string;
  fileName?: string;
  doneBytes?: number;
  totalBytes?: number;
  elapsedMs?: number;
  speedBps?: number;
  error?: string;
  result?: string;
};

type LanSentEntry = {
  name: string;
  size: number;
  isDir: boolean;
  top: boolean;
};

type LanSentRecord = {
  id: string;
  kind: string;
  name: string;
  size: number;
  targetId: string;
  targetName: string;
  sentAtMs: number;
  ok: boolean;
  error: string;
  entries: LanSentEntry[];
};

type LanTransferState = {
  active: boolean;
  direction: string;
  peerName: string;
  fileName: string;
  totalBytes: number;
  doneBytes: number;
  startedAtMs: number;
  elapsedMs: number;
  speedBps: number;
  filesTotal: number;
  filesDone: number;
  currentFile: string;
  error: string | null;
};

type LanReceivedFile = {
  name: string;
  path: string;
  size: number;
  fromName: string;
  receivedAtMs: number;
  entries?: Array<{ name: string; size: number; isDir?: boolean; top?: boolean }>;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "0 MB/s";
  }
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0 秒";
  }
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${(seconds - minutes * 60).toFixed(0)} 秒`;
}

/** 局域网互传 · 最简期：只展示扫描结果，传输能力后续接入。 */
/// 把互传的后端错误归类成一句人话，Toast 里不展示错误码与 IP 列表。
function friendlyLanShareError(text: string): string {
  if (text.includes("10060") || text.includes("10051") || text.includes("连接设备失败")
    || text.includes("timed out") || text.includes("超时") || text.includes("连接")) {
    return "设备无响应，请确认手机端互传已打开且在同一网络";
  }
  if (text.includes("拒收") || text.includes("PIN")) {
    return "对方未接受或 PIN 校验未通过";
  }
  if (text.includes("已有传输")) {
    return "已有传输进行中，请稍后重试";
  }
  if (text.includes("离线")) {
    return "设备已离线，请重新选择设备";
  }
  if (text.includes("保存文件失败") || text.includes("写入文件失败") || text.includes("磁盘")) {
    return "保存文件失败，请检查磁盘空间";
  }
  if (text.includes("未开启")) {
    return "局域网互传未开启";
  }
  return "传输失败，请稍后重试";
}

function LanShareToolPage({ pushAppToast, tool }: { pushAppToast: (text: string) => void; tool: Tool }) {
  const [snapshot, setSnapshot] = useState<LanShareSnapshot | null>(null);
  const [lanDialog, setLanDialog] = useState<"history" | "settings" | null>(null);
  const [lanDialogClosing, setLanDialogClosing] = useState(false);
  const [historyTab, setHistoryTab] = useState<"received" | "sent">("received");
  const [selectedHistory, setSelectedHistory] = useState<string[]>([]);
  const [expandedSentId, setExpandedSentId] = useState<string | null>(null);
  const [expandedReceivedKey, setExpandedReceivedKey] = useState<string | null>(null);
  // 截图快捷互传：本地乐观更新，避免等快照轮询导致文字高亮延迟。
  const [screenshotShareMode, setScreenshotShareModeLocal] = useState<"off" | "auto" | "ask">("off");
  const [showTransferBar, setShowTransferBar] = useState(false);
  const transferHideTimer = useRef<number | null>(null);
  const [pendingDialog, setPendingDialog] = useState(false);
  const [pendingDialogClosing, setPendingDialogClosing] = useState(false);
  const [pinDialogVisible, setPinDialogVisible] = useState(false);
  const [pinDialogClosing, setPinDialogClosing] = useState(false);
  const [pinDialogDevice, setPinDialogDevice] = useState("");
  const [pinCountdown, setPinCountdown] = useState(20);
  const pinDialogWasPendingRef = useRef(false);
  const [noteDevice, setNoteDevice] = useState<LanShareDevice | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteClosing, setNoteClosing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sendingKind, setSendingKind] = useState<"text" | "files" | null>(null);
  const [pendingPaths, setPendingPaths] = useState<string[]>([]);
  const [boundDeviceId, setBoundDeviceId] = useState<string>("");
  const [pinDraft, setPinDraft] = useState<string>("");
  const [pinInput, setPinInput] = useState<string>("");
  const [pinEmptyCount, setPinEmptyCount] = useState(0);
  const pinSendPendingRef = useRef(false);
  const pendingRestoreRef = useRef<string[] | null>(null);
  const pinSendConfirmedRef = useRef(false);

  useEffect(() => {
    if (!tool.enabled) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await invoke<LanShareSnapshot>("lan_share_snapshot");
        if (!cancelled) {
          setSnapshot(next);
        }
      } catch (error) {
        console.warn("lan_share_snapshot failed", error);
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tool.enabled]);

  const devices = snapshot?.devices ?? [];
  const transfer = snapshot?.transfer ?? null;
  const received = snapshot?.received ?? [];
  const sentFiles = (snapshot?.sent ?? []).filter((record) => record.kind === "file");

  const closeLanDialog = () => {
    setLanDialogClosing(true);
    window.setTimeout(() => {
      setLanDialog(null);
      setLanDialogClosing(false);
    }, 170);
  };

  const fileIconFor = (name: string) => {
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic"].includes(ext)) {
      return <ImageIcon color="#22a06b" size={13} />;
    }
    if (["mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v"].includes(ext)) {
      return <Film color="#7c5cff" size={13} />;
    }
    if (["mp3", "wav", "flac", "aac", "ogg", "m4a"].includes(ext)) {
      return <Music color="#e0a100" size={13} />;
    }
    if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) {
      return <FileArchive color="#c2761a" size={13} />;
    }
    if (
      [
        "txt", "md", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv",
        "json", "xml", "html", "css", "js", "ts", "tsx", "rs", "py", "java", "c", "cpp", "h",
      ].includes(ext)
    ) {
      return <FileText color="#2b63e8" size={13} />;
    }
    return <FileIcon color="var(--muted-text)" size={13} />;
  };

  const receivedKey = (file: LanReceivedFile) => `${file.name}|${file.receivedAtMs}`;

  const toggleHistorySelection = (id: string) => {
    setSelectedHistory((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const deleteSelectedHistory = async () => {
    if (selectedHistory.length === 0) {
      return;
    }
    try {
      await invoke("lan_share_delete_history", { ids: selectedHistory, kind: historyTab });
      setSelectedHistory([]);
      pushAppToast("已删除选中记录");
    } catch (error) {
      pushAppToast(`删除失败：${String(error)}`);
    }
  };

  const clearHistory = async () => {
    try {
      await invoke("lan_share_clear_history", { kind: historyTab });
      setSelectedHistory([]);
      pushAppToast("已清空");
    } catch (error) {
      pushAppToast(`清空失败：${String(error)}`);
    }
  };

  const closePendingDialog = () => {
    setPendingDialogClosing(true);
    window.setTimeout(() => {
      setPendingDialog(false);
      setPendingDialogClosing(false);
    }, 170);
  };

  useEffect(() => {
    if (!transfer) {
      return;
    }
    if (transferHideTimer.current) {
      window.clearTimeout(transferHideTimer.current);
      transferHideTimer.current = null;
    }
    setShowTransferBar(true);
    if (transfer.active) {
      return;
    }
    transferHideTimer.current = window.setTimeout(() => {
      setShowTransferBar(false);
      transferHideTimer.current = null;
    }, 8000);
    return () => {
      if (transferHideTimer.current) {
        window.clearTimeout(transferHideTimer.current);
        transferHideTimer.current = null;
      }
    };
  }, [transfer?.active, transfer?.doneBytes, transfer?.totalBytes, transfer?.fileName]);

  useEffect(() => {
    const pending = Boolean(snapshot?.pendingPin);
    if (pending && !pinDialogWasPendingRef.current) {
      setPinDialogDevice(snapshot?.pendingPin?.deviceName ?? "");
      setPinDialogClosing(false);
      setPinDialogVisible(true);
    }
    if (!pending && pinDialogWasPendingRef.current) {
      setPinDialogClosing(true);
      window.setTimeout(() => {
        setPinDialogVisible(false);
        setPinDialogClosing(false);
      }, 170);
    }
    pinDialogWasPendingRef.current = pending;
  }, [snapshot?.pendingPin]);

  useEffect(() => {
    if (snapshot?.error) {
      pushAppToast(snapshot.error);
    }
  }, [snapshot?.error]);

  // PIN 弹窗倒计时（与后端 20 秒等待一致）。
  useEffect(() => {
    if (!pinDialogVisible || pinDialogClosing) {
      return;
    }
    setPinCountdown(20);
    const timer = window.setInterval(() => {
      setPinCountdown((current) => (current > 0 ? current - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pinDialogVisible, pinDialogClosing]);

  const openReceivedFile = async (path: string) => {
    try {
      await invoke("lan_share_open_received_file", { path });
    } catch (error) {
      pushAppToast(String(error));
    }
  };

  const closeNoteDialog = () => {
    setNoteClosing(true);
    window.setTimeout(() => {
      setNoteDevice(null);
      setNoteClosing(false);
    }, 170);
  };

  const saveDeviceNote = async () => {
    const device = noteDevice;
    if (!device) {
      return;
    }
    const note = noteDraft.trim();
    closeNoteDialog();
    try {
      await invoke("lan_share_set_device_note", { deviceId: device.id, note });
      pushAppToast(note ? "备注已保存" : "备注已清除");
    } catch (error) {
      pushAppToast(`设置备注失败：${String(error)}`);
    }
  };

  // 展开的发送明细点击外部自动折叠。
  useEffect(() => {
    if (!expandedSentId) {
      return;
    }
    const onPointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(`[data-sent-id="${expandedSentId}"]`)) {
        return;
      }
      setExpandedSentId(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [expandedSentId]);
  const selected = devices.find((device) => device.id === selectedId) ?? null;

  // 选中的设备离线后清掉选择，避免对着一个不存在的设备发送。
  useEffect(() => {
    if (selectedId && !devices.some((device) => device.id === selectedId)) {
      setSelectedId(null);
    }
  }, [devices, selectedId]);

  // 发送端：需要 PIN 的传输在真正开始收数据时提示校验成功。
  useEffect(() => {
    if (
      pinSendPendingRef.current &&
      !pinSendConfirmedRef.current &&
      transfer?.active &&
      (transfer.doneBytes ?? 0) > 0
    ) {
      pinSendConfirmedRef.current = true;
      pushAppToast("PIN 校验成功，开始发送");
    }
  }, [transfer?.active, transfer?.doneBytes]);

  // 新的 PIN 请求到达时重置空提交计数。
  useEffect(() => {
    setPinEmptyCount(0);
  }, [snapshot?.pendingPin?.deviceId]);

  // 绑定状态以后端为准（持久化在应用数据目录），快照回来后同步到本地状态。
  useEffect(() => {
    setBoundDeviceId(snapshot?.boundDeviceId ?? "");
    setPinDraft(snapshot?.pin ?? "");
  }, [snapshot?.boundDeviceId, snapshot?.pin]);

  // 后端事件：传输开始/结束、PIN 校验成功（避免 1 秒轮询错过快速传输）。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<LanShareEvent>("lan-share-event", ({ payload }) => {
      if (payload.kind === "skipped") {
        const files = Array.isArray(payload.files) ? payload.files : [];
        pushAppToast(`已跳过 ${files.length} 个无法读取的文件：${files.slice(0, 3).join("、")}${files.length > 3 ? "…" : ""}`);
        return;
      }
      if (payload.kind === "text") {
        pushAppToast(`收到 ${payload.fromName ?? "对方"} 发送的文本，已复制到剪贴板`);
        return;
      }
      if (payload.kind === "pin") {
        if (payload.result === "ok") {
          pushAppToast("PIN 校验成功，开始接收");
        }
        return;
      }
      if (payload.kind !== "transfer") {
        return;
      }
      if (payload.active) {
        setShowTransferBar(true);
        return;
      }
      setShowTransferBar(true);
      if (payload.direction === "send") {
        setSendingKind(null);
      }
      if (payload.error) {
        pushAppToast(`传输失败：${friendlyLanShareError(payload.error)}`);
        if (payload.direction === "send" && pendingRestoreRef.current) {
          const restore = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          setPendingPaths((current) => Array.from(new Set([...current, ...restore])));
          pushAppToast("发送失败，已保留待发送列表");
        }
      } else if ((payload.totalBytes ?? 0) > 0) {
        if (payload.direction === "send") {
          pendingRestoreRef.current = null;
        }
        pushAppToast(
          `已${payload.direction === "send" ? "发送" : "接收"} ${payload.fileName}（用时 ${formatDuration(payload.elapsedMs ?? 0)} · 平均 ${formatSpeed(payload.speedBps ?? 0)}）`,
        );
      }
      window.setTimeout(() => setShowTransferBar(false), 8000);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [pushAppToast]);

  // 绑定设备在线时自动预选，省掉每次手动选设备。
  useEffect(() => {
    if (!boundDeviceId) {
      return;
    }
    if (devices.some((device) => device.id === boundDeviceId) && selectedId !== boundDeviceId) {
      setSelectedId(boundDeviceId);
    }
  }, [boundDeviceId, devices, selectedId]);

  const send = async () => {
    if (!selected) {
      pushAppToast("请先在上方选择一台在线设备");
      return;
    }
    if (!draft.trim()) {
      pushAppToast("文本为空");
      return;
    }
    setSendingKind("text");
    try {
      await invoke("lan_share_send_text", { deviceId: selected.id, text: draft });
      setDraft("");
      pushAppToast(`已发送给 ${selected.name}`);
    } catch (error) {
      pushAppToast(`发送失败：${friendlyLanShareError(String(error))}`);
    } finally {
      setSendingKind(null);
    }
  };

  const addPaths = (paths: string[]) => {
    if (paths.length === 0) {
      return;
    }
    setPendingPaths((current) => Array.from(new Set([...current, ...paths])));
    pushAppToast(`已添加到待发送（${paths.length} 项）`);
  };

  const chooseFiles = async () => {
    try {
      const picked = await open({ multiple: true, title: "选择要发送的文件" });
      if (!picked) {
        return;
      }
      addPaths(Array.isArray(picked) ? picked : [picked]);
    } catch (error) {
      pushAppToast(`选择文件失败：${String(error)}`);
    }
  };

  const sendPendingFiles = async () => {
    if (!selected) {
      pushAppToast("请先在上方选择一台在线设备");
      return;
    }
    if (pendingPaths.length === 0) {
      pushAppToast("请先选择要发送的文件");
      return;
    }
    setSendingKind("files");
    try {
      await invoke("lan_share_send_files", { deviceId: selected.id, paths: pendingPaths });
      const needsPin = (snapshot?.pin ?? "").trim() !== "";
      if (needsPin) {
        pinSendPendingRef.current = true;
        pinSendConfirmedRef.current = false;
        pushAppToast(`已向 ${selected.name} 发起传输，等待对方确认 PIN…`);
      } else {
        pushAppToast(`开始发送 ${pendingPaths.length} 项给 ${selected.name}`);
      }
      pendingRestoreRef.current = [...pendingPaths];
      setPendingPaths([]);
    } catch (error) {
      setSendingKind(null);
      pushAppToast(`发送文件失败：${friendlyLanShareError(String(error))}`);
    }
  };

  // 把文件/文件夹拖进工具页即加入待发送列表。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type !== "drop") {
          return;
        }
        addPaths(event.payload.paths);
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
    // 只在工具页挂载时注册一次；addPaths 内部使用函数式更新，不需要重订阅。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleBind = async (deviceId: string) => {
    const next = boundDeviceId === deviceId ? null : deviceId;
    try {
      await invoke("lan_share_set_bound_device", { deviceId: next });
      setBoundDeviceId(next ?? "");
      pushAppToast(next ? "已绑定该设备，之后会自动预选" : "已取消绑定");
    } catch (error) {
      pushAppToast(`绑定失败：${String(error)}`);
    }
  };

  const toggleClipboardSync = async (enabled: boolean) => {
    try {
      await invoke("lan_share_set_clipboard_sync", { enabled });
      pushAppToast(enabled ? "剪贴板自动同步已开启（仅绑定设备）" : "剪贴板自动同步已关闭");
    } catch (error) {
      pushAppToast(`设置失败：${String(error)}`);
    }
  };

  const setScreenshotShareMode = async (mode: "off" | "auto" | "ask") => {
    setScreenshotShareModeLocal(mode);
    try {
      await invoke("lan_share_set_screenshot_share_mode", { mode });
      pushAppToast(
        mode === "off"
          ? "截图快捷互传已关闭"
          : mode === "auto"
            ? "截图保存后将自动发送到绑定设备"
            : "截图保存后将通知询问是否发送",
      );
    } catch (error) {
      setScreenshotShareModeLocal(snapshot?.screenshotShareMode ?? "off");
      pushAppToast(`设置失败：${String(error)}`);
    }
  };

  useEffect(() => {
    setScreenshotShareModeLocal(snapshot?.screenshotShareMode ?? "off");
  }, [snapshot?.screenshotShareMode]);

  const cleanTempFiles = async () => {
    try {
      const removed = await invoke<number>("lan_share_clean_temp");
      pushAppToast(`已清理 ${removed} 个临时文件`);
    } catch (error) {
      pushAppToast(`清理失败：${String(error)}`);
    }
  };

  const openReceivedDir = async () => {
    try {
      await invoke("lan_share_open_received_dir");
    } catch (error) {
      pushAppToast(`打开失败：${String(error)}`);
    }
  };

  const openLatestReceived = async () => {
    try {
      await invoke("lan_share_open_latest_received");
    } catch (error) {
      pushAppToast(String(error));
    }
  };

  const editDeviceNote = (device: LanShareDevice) => {
    setNoteDraft(device.note || "");
    setNoteDevice(device);
  };

  const savePin = async () => {
    try {
      await invoke("lan_share_set_pin", { pin: pinDraft });
      pushAppToast(pinDraft.trim() ? "本机 PIN 已保存" : "已停用接收确认");
    } catch (error) {
      pushAppToast(`保存 PIN 失败：${String(error)}`);
    }
  };

  const rejectPin = async (reason?: string) => {
    try {
      await invoke("lan_share_reject_pin", { reason: reason ?? null });
      setPinInput("");
      setPinEmptyCount(0);
    } catch (error) {
      pushAppToast(`拒绝失败：${String(error)}`);
    }
  };

  const submitPin = async () => {
    const value = pinInput.trim();
    if (!value) {
      const next = pinEmptyCount + 1;
      setPinEmptyCount(next);
      if (next >= 3) {
        await rejectPin("连续 3 次未输入，已拒绝接收");
        return;
      }
      pushAppToast(`请输入 PIN（再空 ${3 - next} 次将拒绝接收）`);
      return;
    }
    try {
      await invoke("lan_share_submit_pin", { pin: value });
      setPinInput("");
      setPinEmptyCount(0);
    } catch (error) {
      pushAppToast(`提交 PIN 失败：${String(error)}`);
    }
  };

  return (
    <section className="tool-page lan-share-page">
      <header className="window-pinner-header">
        <div className="window-pinner-heading">
          <span className="window-pinner-title-icon">
            <ArrowLeftRight size={18} />
          </span>
          <div>
            <h1>{tool.name}</h1>
            <p>{tool.description}</p>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            aria-label="文件传输历史"
            className="lan-share-icon-button"
            onClick={() => setLanDialog("history")}
            title="文件传输历史"
            type="button"
          >
            <HistoryIcon size={16} />
          </button>
          <button
            aria-label="设置"
            className="lan-share-icon-button"
            onClick={() => setLanDialog("settings")}
            title="设置"
            type="button"
          >
            <Settings size={16} />
          </button>
        </div>
      </header>
      {snapshot && snapshot.running ? (
        <>
          <h2>在线设备（{devices.length}）</h2>
          <p className="lan-share-self">
            <span>设备名称：{snapshot.selfName}</span>
            <span>设备PIN：{(snapshot.pin ?? "").trim() || "--"}</span>
            <span>设备IP：{snapshot.localIps.join(" / ")}</span>
          </p>
          {devices.length === 0 ? (
            <p>暂未发现在线设备。请确认手机端「局域网互传」已打开并停留在前台。</p>
          ) : (
            <ul className="lan-share-devices" style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
              {devices.map((device) => (
                <li key={device.id} style={{ marginBottom: 8 }}>
                  <div className="lan-share-device-card">
                    <button
                      className={device.id === selectedId ? "lan-share-device is-selected" : "lan-share-device"}
                      onClick={() => {
                        if (device.id === selectedId) {
                          const onlyBound = devices.length === 1 && device.id === boundDeviceId;
                          if (!onlyBound) {
                            setSelectedId("");
                          }
                        } else {
                          setSelectedId(device.id);
                        }
                      }}
                      style={{
                        alignItems: "flex-start",
                        borderRadius: 6,
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        padding: "12px 96px 12px 14px",
                        textAlign: "left",
                        width: "100%",
                      }}
                      type="button"
                    >
                      <strong style={{ alignItems: "center", display: "flex", gap: 6 }}>
                        {device.os === "android" ? <Smartphone size={14} /> : <Monitor size={14} />}
                        <span>{device.name}</span>
                        {boundDeviceId === device.id ? (
                          <span
                            style={{
                              alignSelf: "center",
                              color: "#E0A100",
                              display: "inline-flex",
                              fontSize: 15,
                              lineHeight: 1,
                              position: "relative",
                              top: -2,
                            }}
                          >
                            ★
                          </span>
                        ) : null}
                        {device.note ? <span className="lan-share-note-tag">{device.note}</span> : null}
                      </strong>
                      <span>
                        {device.os} · {device.ip}
                      </span>
                    </button>
                    <div className="lan-share-device-actions">
                      <button
                        aria-label="备注"
                        className="lan-share-icon-button"
                        onClick={() => void editDeviceNote(device)}
                        title="备注"
                        type="button"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        aria-label={boundDeviceId === device.id ? "取消绑定" : "绑定"}
                        className="lan-share-icon-button"
                        onClick={() => void toggleBind(device.id)}
                        title={boundDeviceId === device.id ? "取消绑定" : "绑定"}
                        type="button"
                      >
                        {boundDeviceId === device.id ? <Link2Off size={14} /> : <Link size={14} />}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
            <textarea
              className="lan-share-textarea"
              onChange={(event) => setDraft(event.currentTarget.value)}
              placeholder={selected ? `发送给 ${selected.name}…` : "先在上方选择一台设备，再输入要发送的文本"}
              value={draft}
            />
            <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                className="lan-share-primary"
                disabled={sendingKind !== null || !selected || !draft.trim()}
                onClick={() => void send()}
                type="button"
              >
                {sendingKind === "text" ? "发送中…" : "发送文本"}
              </button>
              <button
                className="lan-share-primary"
                disabled={sendingKind !== null || !selected || pendingPaths.length === 0}
                onClick={() => void sendPendingFiles()}
                type="button"
              >
                {sendingKind === "files" ? "发送中…" : `发送文件（${pendingPaths.length}）`}
              </button>
              <button onClick={() => void chooseFiles()} type="button">
                选择文件…
              </button>
              <button onClick={() => setPendingDialog(true)} type="button">
                待发送列表（{pendingPaths.length}）
              </button>
            </div>
          </div>

          {showTransferBar && transfer ? (
            <div
              style={{
                background: "var(--panel-bg)",
                borderTop: "1px solid var(--soft-border)",
                bottom: 0,
                marginTop: 14,
                padding: "10px 0 6px",
                position: "sticky",
                zIndex: 5,
              }}
            >
              <div style={{ color: "#666", fontSize: 12, marginBottom: 4 }}>
                {transfer.active
                  ? `${transfer.direction === "send" ? "发送" : "接收"}中：${transfer.currentFile || transfer.fileName}${
                      transfer.filesTotal > 1
                        ? `（第 ${Math.min(transfer.filesDone + 1, transfer.filesTotal)}/${transfer.filesTotal} 个）`
                        : ""
                    }`
                  : `上次传输：${transfer.fileName}`}
              </div>
              <progress
                max={Math.max(transfer.totalBytes, 1)}
                style={{
                  accentColor: transfer.error ? "#d33" : transfer.active ? "#30b4ff" : "#16a34a",
                  width: "100%",
                }}
                value={transfer.doneBytes}
              />
              <div
                style={{
                  color: transfer.error ? "#d33" : transfer.active ? "#888" : "#16a34a",
                  fontSize: 12,
                  marginTop: 4,
                }}
              >
                {transfer.active
                  ? `${formatBytes(transfer.doneBytes)} / ${formatBytes(transfer.totalBytes)} · ${formatSpeed(transfer.speedBps)} · 已用 ${formatDuration(transfer.elapsedMs)}`
                  : transfer.error
                    ? `${formatBytes(transfer.doneBytes)} / ${formatBytes(transfer.totalBytes)} · 传输失败`
                    : `✓ 已完成 · ${formatBytes(transfer.totalBytes)} · 用时 ${formatDuration(transfer.elapsedMs)} · 平均 ${formatSpeed(transfer.speedBps)}`}
              </div>
            </div>
          ) : null}

        </>
      ) : null}
      {lanDialog
        ? createPortal(
        <div
          className={`dialog-backdrop ${lanDialogClosing ? "closing" : ""}`}
          onMouseDown={closeLanDialog}
          role="presentation"
        >
          <section
            aria-modal="true"
            className={`update-dialog lan-share-dialog ${lanDialog === "history" ? "lan-share-history-dialog" : ""} ${lanDialog === "settings" ? "lan-share-settings-dialog" : ""} ${lanDialogClosing ? "closing" : ""}`}
            onMouseDown={(event) => event.stopPropagation()}
            role="dialog"
            style={{
              height: lanDialog === "settings" ? 320 : 400,
              maxWidth: lanDialog === "settings" ? 480 : 520,
              width: `min(${lanDialog === "settings" ? 480 : 520}px, 92vw)`,
            }}
          >
            <header className="update-dialog-header">
              <div className="update-dialog-icon">
                {lanDialog === "history" ? <HistoryIcon size={16} /> : <Settings size={16} />}
              </div>
              <div>
                <h2>{lanDialog === "history" ? "文件传输历史" : "设置"}</h2>
                <p>{lanDialog === "history" ? "接收与发送的文件" : "剪贴板、PIN 与接收目录"}</p>
              </div>
              <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
                {lanDialog === "history" ? (
                  <SegmentedControl
                    ariaLabel="历史类型"
                    onChange={(value) => setHistoryTab(value)}
                    options={[
                      { value: "received" as const, label: "接收" },
                      { value: "sent" as const, label: "发送" },
                    ]}
                    value={historyTab}
                  />
                ) : null}
                <button aria-label="关闭" className="dialog-close-button" onClick={closeLanDialog} type="button">
                  <X size={18} />
                </button>
              </div>
            </header>
            <div className="lan-share-dialog-body">
              {lanDialog === "history" ? (
                historyTab === "received" ? (
                  <>
                    {received.length === 0 ? (
                      <div style={{ alignItems: "center", color: "var(--muted-text)", display: "flex", flex: 1, fontSize: 12, justifyContent: "center", minHeight: 240 }}>
                        暂无。手机端发送的文件会出现在这里。
                      </div>
                    ) : (
                      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                        {received
                          .slice()
                          .reverse()
                          .map((file) => {
                            const key = receivedKey(file);
                            const entries = file.entries ?? [];
                            const expandable = entries.length > 1;
                            const expanded = expandable && expandedReceivedKey === key;
                            return (
                              <li
                                className="lan-share-history-item"
                                key={key}
                                style={{ alignItems: "flex-start", borderBottom: "1px solid var(--soft-border)", display: "flex", gap: 8, padding: "8px 0" }}
                              >
                                <input
                                  checked={selectedHistory.includes(key)}
                                  onChange={() => toggleHistorySelection(key)}
                                  style={{ marginTop: 3 }}
                                  type="checkbox"
                                />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ alignItems: "center", display: "flex", gap: 6, fontWeight: 600 }}>
                                    {expandable ? <FolderOpen size={13} /> : fileIconFor(file.name)}
                                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {expandable ? `${entries.length} 个文件` : file.name}
                                    </span>
                                    {expandable ? (
                                      <button
                                        aria-label={expanded ? "收起明细" : "展开明细"}
                                        onClick={() => setExpandedReceivedKey(expanded ? null : key)}
                                        style={{
                                          background: "transparent",
                                          border: 0,
                                          color: "var(--muted-text)",
                                          cursor: "pointer",
                                          display: "grid",
                                          padding: 0,
                                          placeItems: "center",
                                        }}
                                        type="button"
                                      >
                                        <ChevronRight
                                          size={13}
                                          style={{ transform: expanded ? "rotate(90deg)" : "none", transition: "transform 140ms ease" }}
                                        />
                                      </button>
                                    ) : null}
                                    <button
                                      aria-label="打开所在位置"
                                      className="lan-share-open-button"
                                      onClick={() => void openReceivedFile(file.path)}
                                      title={file.path}
                                      type="button"
                                    >
                                      <FolderOpen size={13} />
                                    </button>
                                  </div>
                                  <div style={{ color: "var(--muted-text)", fontSize: 12, marginTop: 2 }}>
                                    {formatBytes(file.size)} · 来自 {file.fromName || "未知设备"} ·{" "}
                                    {new Date(file.receivedAtMs).toLocaleString()}
                                  </div>
                                  {expanded ? (
                                    <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
                                      {entries.map((entry, index) => (
                                        <li
                                          key={`${key}-${index}`}
                                          style={{ alignItems: "center", color: "var(--text)", display: "flex", fontSize: 11, gap: 6, padding: "3px 0 3px 18px" }}
                                        >
                                          {entry.isDir ? <FolderOpen size={12} /> : fileIconFor(entry.name)}
                                          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                            {entry.name.split(/[\\/]/).pop()}
                                          </span>
                                          <span style={{ color: "var(--muted-text)" }}>{formatBytes(entry.size)}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                      </ul>
                    )}
                  </>
                ) : (
                  <>
                    {sentFiles.length === 0 ? (
                      <div style={{ alignItems: "center", color: "var(--muted-text)", display: "flex", flex: 1, fontSize: 12, justifyContent: "center", minHeight: 240 }}>
                        暂无。你发送的文件会出现在这里。
                      </div>
                    ) : (
                      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                        {sentFiles
                          .slice()
                          .reverse()
                          .map((record) => {
                            const topDirs = record.entries.filter((entry) => entry.top && entry.isDir).length;
                            const topFiles = record.entries.filter((entry) => entry.top && !entry.isDir).length;
                            const expandable = topDirs > 0 || topFiles > 1;
                            const expanded = expandable && expandedSentId === record.id;
                            return (
                              <li
                                data-sent-id={record.id}
                                key={record.id}
                                style={{ borderBottom: "1px solid var(--soft-border)", padding: "8px 0" }}
                              >
                                <div style={{ alignItems: "flex-start", display: "flex", gap: 8 }}>
                                  <input
                                    checked={selectedHistory.includes(record.id)}
                                    onChange={() => toggleHistorySelection(record.id)}
                                    style={{ marginTop: 3 }}
                                    type="checkbox"
                                  />
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <button
                                      onClick={() => {
                                        if (expandable) {
                                          setExpandedSentId(expanded ? null : record.id);
                                        }
                                      }}
                                      style={{
                                        alignItems: "center",
                                        background: "transparent",
                                        border: 0,
                                        color: "inherit",
                                        cursor: "pointer",
                                        display: "flex",
                                        fontWeight: 600,
                                        gap: 6,
                                        padding: 0,
                                        textAlign: "left",
                                        width: "100%",
                                      }}
                                      type="button"
                                    >
                                      {expandable ? <FolderOpen size={13} /> : fileIconFor(record.name)}
                                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                        {record.name}
                                      </span>
                                      {expandable ? (
                                        <ChevronRight
                                          size={13}
                                          style={{
                                            flex: "none",
                                            marginLeft: "auto",
                                            transform: expanded ? "rotate(90deg)" : "none",
                                            transition: "transform 140ms ease",
                                          }}
                                        />
                                      ) : null}
                                    </button>
                                    <div style={{ color: "var(--muted-text)", fontSize: 12, marginTop: 2 }}>
                                      {formatBytes(record.size)} · 发给 {record.targetName} ·{" "}
                                      {new Date(record.sentAtMs).toLocaleString()}
                                    </div>
                                    {!record.ok ? (
                                      <div style={{ color: "#d33", fontSize: 12, marginTop: 2 }}>失败：{record.error}</div>
                                    ) : null}
                                    {expanded ? (
                                      <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
                                        {record.entries.map((entry) => (
                                          <li
                                            key={`${record.id}-${entry.name}`}
                                            style={{
                                              alignItems: "center",
                                              color: "var(--muted-text)",
                                              display: "flex",
                                              fontSize: 12,
                                              gap: 6,
                                              padding: "3px 0",
                                              paddingLeft: entry.top ? 0 : 14,
                                            }}
                                          >
                                            {entry.isDir ? <FolderOpen size={12} /> : fileIconFor(entry.name)}
                                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                              {entry.name}
                                            </span>
                                            <span style={{ flex: "none", marginLeft: "auto" }}>{formatBytes(entry.size)}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    ) : null}
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                      </ul>
                    )}
                  </>
                )
              ) : (
                <>
<label style={{ alignItems: "center", display: "flex", gap: 8, marginTop: 8 }}>
            <input
              checked={snapshot?.clipboardSync ?? false}
              onChange={(event) => void toggleClipboardSync(event.currentTarget.checked)}
              type="checkbox"
            />
            <span style={{ color: "#666", fontSize: 12 }}>
              自动同步剪贴板（仅对绑定设备，手机需在前台）
            </span>
          </label>

          <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 8, margin: "-4px 0 -10px" }}>
            <span style={{ color: "#666", fontSize: 12 }}>截图快捷互传</span>
            <span
              aria-label="截图快捷互传说明"
              title="开启后，截图保存成功时若已绑定设备且在线：自动发送，或弹出浮窗卡片（点击卡片发送）。"
              style={{
                alignItems: "center",
                background: "var(--primary-soft)",
                border: "1px solid color-mix(in srgb, var(--primary) 45%, transparent)",
                borderRadius: "50%",
                color: "var(--primary)",
                cursor: "help",
                display: "inline-flex",
                fontSize: 10,
                fontWeight: 700,
                height: 16,
                justifyContent: "center",
                width: 16,
              }}
            >
              !
            </span>
            <SegmentedControl
              ariaLabel="截图快捷互传"
              onChange={(value) => void setScreenshotShareMode(value)}
              options={[
                { value: "off" as const, label: "关闭" },
                { value: "auto" as const, label: "自动发送" },
                { value: "ask" as const, label: "每次询问" },
              ]}
              value={screenshotShareMode}
            />
          </div>

<div style={{ alignItems: "center", display: "flex", gap: 8, marginTop: 8 }}>
            <span style={{ color: "#666", fontSize: 12 }}>本机 PIN</span>
            <input
              className="lan-share-input"
              onChange={(event) => setPinDraft(event.currentTarget.value)}
              placeholder="留空表示不启用接收确认"
              style={{ flex: 1 }}
              value={pinDraft}
            />
            <button onClick={() => void savePin()} type="button">
              保存
            </button>
          </div>

<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button onClick={() => void openLatestReceived()} style={{ height: 36 }} type="button">
                打开最近收到的文件
              </button>
              <button onClick={() => void cleanTempFiles()} style={{ height: 36 }} type="button">
                清理临时文件
              </button>
              <button onClick={() => void openReceivedDir()} style={{ height: 36 }} type="button">
                打开接收目录
              </button>
            </div>
                </>
              )}
            </div>
            {lanDialog === "history" ? (
              <div className="update-dialog-actions">
                <button disabled={selectedHistory.length === 0} onClick={() => void deleteSelectedHistory()} type="button">
                  删除选中
                </button>
                <button
                  disabled={historyTab === "received" ? received.length === 0 : sentFiles.length === 0}
                  onClick={() => void clearHistory()}
                  type="button"
                >
                  清空
                </button>
              </div>
            ) : null}
          </section>
        </div>,
        document.body,
      )
        : null}

      {pinDialogVisible
        ? createPortal(
            <div className={`dialog-backdrop ${pinDialogClosing ? "closing" : ""}`} role="presentation">
              <section
                aria-modal="true"
                className={`update-dialog lan-share-dialog ${pinDialogClosing ? "closing" : ""}`}
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
                style={{ width: 440 }}
              >
                <header className="update-dialog-header">
                  <div className="update-dialog-icon">
                    <KeyRound size={16} />
                  </div>
                  <div>
                    <h2>PIN 校验（剩余 {pinCountdown} 秒）</h2>
                    <p>{pinDialogDevice} 请求发送，需要输入对方 PIN</p>
                  </div>
                </header>
                <div className="lan-share-dialog-body">
                  <input
                    autoFocus
                    className="lan-share-input"
                    onChange={(event) => setPinInput(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void submitPin();
                      }
                    }}
                    placeholder="对方 PIN"
                    value={pinInput}
                  />
                </div>
                <div className="update-dialog-actions">
                  <button onClick={() => void rejectPin()} type="button">
                    拒绝
                  </button>
                  <button
                    className="lan-share-primary"
                    disabled={pinCountdown === 0}
                    onClick={() => void submitPin()}
                    type="button"
                  >
                    确认
                  </button>
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}

      {pendingDialog
        ? createPortal(
            <div
              className={`dialog-backdrop ${pendingDialogClosing ? "closing" : ""}`}
              onMouseDown={closePendingDialog}
              role="presentation"
            >
              <section
                aria-modal="true"
                className={`update-dialog lan-share-dialog lan-share-pending-dialog ${pendingDialogClosing ? "closing" : ""}`}
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
                style={{ height: 380, maxWidth: 560, width: "min(560px, 92vw)" }}
              >
                <header className="update-dialog-header">
                  <div className="update-dialog-icon">
                    <FileIcon size={16} />
                  </div>
                  <div>
                    <h2>待发送列表</h2>
                    <p>共 {pendingPaths.length} 项</p>
                  </div>
                  <button aria-label="关闭" className="dialog-close-button" onClick={closePendingDialog} type="button">
                    <X size={18} />
                  </button>
                </header>
                <div className="lan-share-dialog-body">
                  {pendingPaths.length === 0 ? (
                    <div style={{ alignItems: "center", color: "var(--muted-text)", display: "flex", flex: 1, fontSize: 12, justifyContent: "center", minHeight: 120 }}>
                      暂无待发送项。先点「选择文件…」。
                    </div>
                  ) : (
                    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                      {pendingPaths.map((path) => (
                        <li
                          className="lan-share-pending-item"
                          key={path}
                          style={{
                            alignItems: "center",
                            borderBottom: "1px solid var(--soft-border)",
                            display: "flex",
                            fontSize: 12,
                            gap: 6,
                            padding: "6px 0",
                          }}
                        >
                          {/\.[^./\\]+$/.test(path) ? fileIconFor(path) : <FolderOpen size={12} />}
                          <span
                            style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                            title={path}
                          >
                            {path.split(/[\\/]/).pop()}
                          </span>
                          <button
                            aria-label="移除"
                            className="lan-share-pending-remove"
                            onClick={() => setPendingPaths((current) => current.filter((item) => item !== path))}
                            title="移除"
                            type="button"
                          >
                            <X size={13} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="update-dialog-actions">
                  <button disabled={pendingPaths.length === 0} onClick={() => setPendingPaths([])} type="button">
                    清空
                  </button>
                  <button className="lan-share-primary" onClick={closePendingDialog} type="button">
                    关闭
                  </button>
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}

      {noteDevice
        ? createPortal(
            <div
              className={`dialog-backdrop ${noteClosing ? "closing" : ""}`}
              onMouseDown={closeNoteDialog}
              role="presentation"
            >
              <section
                aria-modal="true"
                className={`update-dialog lan-share-dialog ${noteClosing ? "closing" : ""}`}
                onMouseDown={(event) => event.stopPropagation()}
                role="dialog"
                style={{ maxWidth: 420, width: "min(420px, 92vw)" }}
              >
                <header className="update-dialog-header">
                  <div className="update-dialog-icon">
                    <Pencil size={16} />
                  </div>
                  <div>
                    <h2>设置备注</h2>
                    <p>给 {noteDevice.name} 设置备注（留空清除）</p>
                  </div>
                  <button aria-label="关闭" className="dialog-close-button" onClick={closeNoteDialog} type="button">
                    <X size={18} />
                  </button>
                </header>
                <div className="lan-share-dialog-body">
                  <input
                    autoFocus
                    className="lan-share-input"
                    onChange={(event) => setNoteDraft(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void saveDeviceNote();
                      }
                    }}
                    placeholder="备注名（留空清除）"
                    value={noteDraft}
                  />
                </div>
                <div className="update-dialog-actions">
                  <button onClick={closeNoteDialog} type="button">
                    取消
                  </button>
                  <button className="lan-share-primary" onClick={() => void saveDeviceNote()} type="button">
                    确定
                  </button>
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

type ScreenshotDefaults = {
  saveDir: string;
  palette: string[];
  fileTemplate: string;
  dimColor: string;
  dimOpacity: number;
  magnifierGrid: boolean;
  magnifierGridColor: string;
  guidesMode: string;
  guidesColor: string;
  cursorGuideColor: string;
  guidesWidth: number;
  cursorGuideWidth: number;
  pinLock: string;
  pinDoubleClick: string;
  pinConfirmClose: boolean;
  pinShadow: boolean;
  pinHistory: number;
};

type ScreenshotTab = "capture" | "pin" | "save" | "annotate" | "hotkey";

/// 截图 UI 检测模式：本轮只实现「仅窗口」，「窗口和UI」置灰待后续。
type UiDetectionMode = "none" | "window" | "window_ui";

/// 贴图组快捷键：由截图工具页「快捷键」标签配置，不在全局设置里重复出现。
const PIN_HOTKEY_IDS = ["screenshot_pin", "pin_restore", "pin_close_all", "pin_toggle_visible", "pin_passthrough"];


function ScreenshotToolPage({ appHotkeys, settings, setSnapshot, tool, tools, updateSettings }: {
  appHotkeys: Tool[];
  settings?: AppSettings;
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tool: Tool;
  tools: Tool[];
  updateSettings: (patch: SettingsPatch) => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<ScreenshotTab>("capture");
  const [defaults, setDefaults] = useState<ScreenshotDefaults | null>(null);
  const [templateDraft, setTemplateDraft] = useState(settings?.screenshotFileTemplate ?? "");
  const [notice, setNotice] = useState<HotkeyNotice | null>(null);
  const [noticeClosing, setNoticeClosing] = useState(false);
  // 辅助线子设置默认收起，只影响可见性，不影响辅助线本身是否生效。
  const [guidesExpanded, setGuidesExpanded] = useState(false);

  const manualDir = settings?.screenshotManualSaveDir ?? "";
  const quickDir = settings?.screenshotQuickSaveDir ?? "";
  const palette = settings?.screenshotPalette ?? [];
  const template = settings?.screenshotFileTemplate ?? "";
  const dimColor = settings?.screenshotDimColor ?? "#000000";
  const dimOpacity = settings?.screenshotDimOpacity ?? 45;
  const grid = settings?.screenshotMagnifierGrid ?? true;
  const gridColor = settings?.screenshotMagnifierGridColor ?? "#666666";
  const guidesMode = settings?.screenshotGuidesMode ?? "alt";
  const guidesColor = settings?.screenshotGuidesColor ?? "#30B4FF";
  const cursorGuideColor = settings?.screenshotCursorGuideColor ?? "#808080";
  const guidesWidth = settings?.screenshotGuidesWidth ?? 1;
  const cursorGuideWidth = settings?.screenshotCursorGuideWidth ?? 1;
  const pinLock = settings?.screenshotPinLock ?? "none";
  const pinDoubleClick = settings?.screenshotPinDoubleClick ?? "none";
  const pinConfirmClose = settings?.screenshotPinConfirmClose ?? false;
  const pinShadow = settings?.screenshotPinShadow ?? true;
  const pinHistory = settings?.screenshotPinHistory ?? 20;
  const pinAutoCopyText = settings?.screenshotPinAutoCopyText ?? false;
  const uiDetection: UiDetectionMode = (settings?.screenshotUiDetection ?? "none") as UiDetectionMode;
  const currentHotkey = tools.find((item) => item.id === "screenshot")?.hotkey ?? tool.hotkey;
  const currentHotkeyKind = tools.find((item) => item.id === "screenshot")?.hotkeyKind ?? tool.hotkeyKind;
  const currentHotkeyError = tools.find((item) => item.id === "screenshot")?.hotkeyError ?? null;
  // 贴图组的快捷键与截图快捷键一样走工具页配置。
  const pinHotkeys = appHotkeys.filter((item) => item.supportsHotkey && PIN_HOTKEY_IDS.includes(item.id));
  const hotkeyTargets: HotkeyRowTarget[] = [
    ...appHotkeys.filter((item) => item.supportsHotkey).map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
    ...tools
      .filter((item) => item.supportsHotkey && item.id !== "screenshot")
      .map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
  ];

  useEffect(() => {
    void invoke<ScreenshotDefaults>("get_screenshot_defaults")
      .then(setDefaults)
      .catch(() => setDefaults(null));
  }, []);

  useEffect(() => setTemplateDraft(template), [template]);

  // 每次切换标签（截图/贴图/保存/标注/快捷键）再回到「截图」，辅助线分组都回到默认收起。
  useEffect(() => {
    setGuidesExpanded(false);
  }, [activeTab]);

  function showNotice(nextNotice: HotkeyNotice) {
    setNoticeClosing(false);
    setNotice(nextNotice);
  }

  function closeNotice() {
    setNoticeClosing(true);
    window.setTimeout(() => {
      setNotice(null);
      setNoticeClosing(false);
    }, 180);
  }

  async function changeDir(kind: "manual" | "quick") {
    const current = kind === "manual" ? manualDir : quickDir;
    const selected = await open({
      defaultPath: current || defaults?.saveDir || undefined,
      directory: true,
      multiple: false,
      title: kind === "manual" ? "选择手动保存目录" : "选择快捷保存目录",
    });
    if (typeof selected === "string") {
      void updateSettings(kind === "manual" ? { screenshotManualSaveDir: selected } : { screenshotQuickSaveDir: selected });
    }
  }

  function commitTemplate() {
    const next = templateDraft.trim();
    if (next === template) {
      return;
    }
    void updateSettings({ screenshotFileTemplate: next || defaults?.fileTemplate || "" });
  }

  function updateColor(index: number, value: string) {
    const next = [...palette];
    next[index] = value.toUpperCase();
    void updateSettings({ screenshotPalette: next });
  }

  function renderDirRow(kind: "manual" | "quick") {
    const value = kind === "manual" ? manualDir : quickDir;
    return (
      <div className="settings-row stack" key={kind}>
        <div>
          <h2>{kind === "manual" ? "手动保存目录" : "快捷保存目录"}</h2>
          <p>{kind === "manual" ? "点覆盖层「保存」按钮时，目录选择器默认打开这里" : "在覆盖层内按 Ctrl+S 直接保存到这里"}</p>
          <p>{defaults?.saveDir ? `默认目录：${defaults.saveDir}` : "留空时使用默认截图目录"}</p>
        </div>
        <div className="settings-inline wide">
          <input className="settings-input mono" placeholder="默认截图目录" readOnly value={value} />
          <button className="secondary-action icon-text-action" onClick={() => void changeDir(kind)} type="button"><FolderOpen size={13} />更改</button>
          <button className="secondary-action" onClick={() => void invoke("open_screenshot_dir", { saveDir: value })} type="button">打开</button>
          {value ? (
            <button
              aria-label={kind === "manual" ? "恢复默认手动保存目录" : "恢复默认快捷保存目录"}
              className="icon-action"
              onClick={() => void updateSettings(kind === "manual" ? { screenshotManualSaveDir: "" } : { screenshotQuickSaveDir: "" })}
              type="button"
            >
              <RotateCcw size={13} />
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <section className="tool-page screenshot-page">
      <header className="screenshot-header">
        <div className="screenshot-heading">
          <span className="screenshot-title-icon"><Crop size={18} /></span>
          <div>
            <h1>{tool.name}</h1>
            <p>{tool.description}</p>
          </div>
        </div>
      </header>

      <div className="settings-tabs" role="tablist" aria-label="截图设置分类">
        <SettingsTabButton active={activeTab === "capture"} icon={<Crop size={14} />} label="截图" onClick={() => setActiveTab("capture")} />
        <SettingsTabButton active={activeTab === "pin"} icon={<Pin size={14} />} label="贴图" onClick={() => setActiveTab("pin")} />
        <SettingsTabButton active={activeTab === "save"} icon={<FolderOpen size={14} />} label="保存" onClick={() => setActiveTab("save")} />
        <SettingsTabButton active={activeTab === "annotate"} icon={<Pencil size={14} />} label="标注" onClick={() => setActiveTab("annotate")} />
        <SettingsTabButton active={activeTab === "hotkey"} icon={<Keyboard size={14} />} label="快捷键" onClick={() => setActiveTab("hotkey")} />
      </div>

      <section className="settings-panel">
        {activeTab === "capture" ? (
          <div className="settings-section page-enter">
            <div className="settings-row">
              <div>
                <h2>未选区域颜色</h2>
                <p>选区之外压暗层的颜色与不透明度</p>
              </div>
              <div className="screenshot-color-row">
                <input
                  aria-label="未选区域颜色"
                  className="screenshot-color-input"
                  onChange={(event) => void updateSettings({ screenshotDimColor: event.currentTarget.value.toUpperCase() })}
                  type="color"
                  value={dimColor}
                />
                <input
                  aria-label="未选区域不透明度"
                  className="screenshot-range"
                  max={100}
                  min={0}
                  onChange={(event) => void updateSettings({ screenshotDimOpacity: Number(event.currentTarget.value) })}
                  type="range"
                  value={dimOpacity}
                />
                <span className="screenshot-range-value">{dimOpacity}%</span>
                {defaults ? (
                  <button
                    aria-label="恢复默认遮罩"
                    className="icon-action"
                    disabled={dimColor.toUpperCase() === defaults.dimColor && dimOpacity === defaults.dimOpacity}
                    onClick={() => void updateSettings({ screenshotDimColor: defaults.dimColor, screenshotDimOpacity: defaults.dimOpacity })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="settings-row">
              <div>
                <h2>放大镜网格线</h2>
                <p>选区阶段放大镜里的分格线</p>
              </div>
              <div className="screenshot-color-row">
                <button
                  aria-pressed={grid}
                  className={`switch ${grid ? "on" : ""}`}
                  onClick={() => void updateSettings({ screenshotMagnifierGrid: !grid })}
                  type="button"
                >
                  <span />
                </button>
                {grid ? (
                  <input
                    aria-label="放大镜网格线颜色"
                    className="screenshot-color-input"
                    onChange={(event) => void updateSettings({ screenshotMagnifierGridColor: event.currentTarget.value.toUpperCase() })}
                    type="color"
                    value={gridColor}
                  />
                ) : null}
                {defaults ? (
                  <button
                    aria-label="恢复默认网格线"
                    className="icon-action"
                    disabled={grid === defaults.magnifierGrid && gridColor.toUpperCase() === defaults.magnifierGridColor}
                    onClick={() => void updateSettings({ screenshotMagnifierGrid: defaults.magnifierGrid, screenshotMagnifierGridColor: defaults.magnifierGridColor })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div
              aria-expanded={guidesExpanded}
              className="settings-row settings-row-toggle"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest(".settings-controls")) {
                  return;
                }
                setGuidesExpanded((value) => !value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setGuidesExpanded((value) => !value);
                }
              }}
              role="button"
              tabIndex={0}
            >
              <div>
                <h2 className="settings-row-title">
                  显示辅助线
                  {guidesExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </h2>
                <p>灰色实线十字跟随光标；蓝色虚线为屏幕中心十字与选区边线/中心延长线</p>
              </div>
              <div className="screenshot-color-row settings-controls">
                <select
                  aria-label="显示辅助线"
                  className="settings-select"
                  onChange={(event) => {
                    const nextMode = event.currentTarget.value;
                    // 切到「不显示」时若正展开，收起子设置，避免出现「箭头展开、下面空白」的错位。
                    if (nextMode === "off") {
                      setGuidesExpanded(false);
                    }
                    void updateSettings({ screenshotGuidesMode: nextMode });
                  }}
                  value={guidesMode}
                >
                  <option value="always">始终显示</option>
                  <option value="alt">按 Alt 显示</option>
                  <option value="off">不显示</option>
                </select>
              </div>
            </div>
            {guidesExpanded ? (
              <>
            <div className="settings-row sub">
              <div>
                <h2>辅助线颜色</h2>
                <p>屏幕中心十字、选区边线与中心十字的颜色（虚线）</p>
              </div>
              <div className="screenshot-color-row">
                <input
                  aria-label="辅助线颜色"
                  className="screenshot-color-input"
                  onChange={(event) => void updateSettings({ screenshotGuidesColor: event.currentTarget.value.toUpperCase() })}
                  type="color"
                  value={guidesColor}
                />
                {defaults ? (
                  <button
                    aria-label="恢复默认辅助线颜色"
                    className="icon-action"
                    disabled={guidesColor.toUpperCase() === defaults.guidesColor}
                    onClick={() => void updateSettings({ screenshotGuidesColor: defaults.guidesColor })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="settings-row sub">
              <div>
                <h2>光标十字颜色</h2>
                <p>跟随鼠标的实线十字颜色</p>
              </div>
              <div className="screenshot-color-row">
                <input
                  aria-label="光标十字颜色"
                  className="screenshot-color-input"
                  onChange={(event) => void updateSettings({ screenshotCursorGuideColor: event.currentTarget.value.toUpperCase() })}
                  type="color"
                  value={cursorGuideColor}
                />
                {defaults ? (
                  <button
                    aria-label="恢复默认光标十字颜色"
                    className="icon-action"
                    disabled={cursorGuideColor.toUpperCase() === defaults.cursorGuideColor}
                    onClick={() => void updateSettings({ screenshotCursorGuideColor: defaults.cursorGuideColor })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="settings-row sub">
              <div>
                <h2>辅助线宽度</h2>
                <p>屏幕中心十字、选区边线与中心十字的粗细</p>
              </div>
              <div className="screenshot-color-row">
                <select
                  aria-label="辅助线宽度"
                  className="settings-select"
                  onChange={(event) => void updateSettings({ screenshotGuidesWidth: Number(event.currentTarget.value) })}
                  value={guidesWidth}
                >
                  {[1, 2, 3, 4, 5].map((width) => <option key={width} value={width}>{width} px</option>)}
                </select>
                {defaults ? (
                  <button
                    aria-label="恢复默认辅助线宽度"
                    className="icon-action"
                    disabled={guidesWidth === defaults.guidesWidth}
                    onClick={() => void updateSettings({ screenshotGuidesWidth: defaults.guidesWidth })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="settings-row sub">
              <div>
                <h2>光标十字宽度</h2>
                <p>跟随鼠标的实线十字粗细</p>
              </div>
              <div className="screenshot-color-row">
                <select
                  aria-label="光标十字宽度"
                  className="settings-select"
                  onChange={(event) => void updateSettings({ screenshotCursorGuideWidth: Number(event.currentTarget.value) })}
                  value={cursorGuideWidth}
                >
                  {[1, 2, 3, 4, 5].map((width) => <option key={width} value={width}>{width} px</option>)}
                </select>
                {defaults ? (
                  <button
                    aria-label="恢复默认光标十字宽度"
                    className="icon-action"
                    disabled={cursorGuideWidth === defaults.cursorGuideWidth}
                    onClick={() => void updateSettings({ screenshotCursorGuideWidth: defaults.cursorGuideWidth })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
              </>
            ) : null}
            <div className="settings-row">
              <div>
                <h2>UI 检测</h2>
                <p>鼠标移到窗口上时预选该窗口；「窗口和UI」将在后续版本支持</p>
              </div>
              <SegmentedControl
                ariaLabel="UI 检测"
                onChange={(value) => void updateSettings({ screenshotUiDetection: value })}
                options={[
                  { value: "none" as UiDetectionMode, label: "不检测" },
                  { value: "window" as UiDetectionMode, label: "仅窗口" },
                  { value: "window_ui" as UiDetectionMode, label: "窗口和UI", disabled: true },
                ]}
                value={uiDetection}
              />
            </div>
            <div className="settings-row">
              <div>
                <h2>跳过标注并自动保存</h2>
                <p>按住 Ctrl 拖选或点击预选区，直接保存并退出（与快捷保存一致，会触发互传联动）</p>
              </div>
              <div className="screenshot-color-row">
                <button
                  aria-pressed={settings?.screenshotQuickSaveMode === "ctrl"}
                  className={`switch ${settings?.screenshotQuickSaveMode === "ctrl" ? "on" : ""}`}
                  onClick={() => void updateSettings({
                    screenshotQuickSaveMode: settings?.screenshotQuickSaveMode === "ctrl" ? "off" : "ctrl",
                  })}
                  type="button"
                >
                  <span />
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === "pin" ? (
          <div className="settings-section page-enter">
            <div className="settings-row">
              <div>
                <h2>锁定类型</h2>
                <p>贴图窗口贴出后默认的锁定方式</p>
              </div>
              <select
                className="settings-select"
                onChange={(event) => void updateSettings({ screenshotPinLock: event.currentTarget.value })}
                value={pinLock}
              >
                <option value="none">不锁定</option>
                <option value="position">锁定位置（仍可缩放）</option>
                <option value="all">全部锁定</option>
              </select>
            </div>
            <div className="settings-row">
              <div>
                <h2>双击动作</h2>
                <p>在贴图窗口上双击时做什么</p>
              </div>
              <select
                className="settings-select"
                onChange={(event) => void updateSettings({ screenshotPinDoubleClick: event.currentTarget.value })}
                value={pinDoubleClick}
              >
                <option value="none">不处理</option>
                <option value="close">关闭贴图</option>
                <option value="copy">复制到剪贴板</option>
              </select>
            </div>
            <div className="settings-row">
              <div>
                <h2>关闭前确认</h2>
                <p>关闭贴图窗口时先弹窗确认</p>
              </div>
              <button
                aria-label="关闭前确认"
                className={`switch ${pinConfirmClose ? "on" : ""}`}
                onClick={() => void updateSettings({ screenshotPinConfirmClose: !pinConfirmClose })}
                type="button"
              >
                <span />
              </button>
            </div>
            <div className="settings-row">
              <div>
                <h2>窗口阴影</h2>
                <p>给贴图窗口加一圈系统投影</p>
              </div>
              <button
                aria-label="窗口阴影"
                className={`switch ${pinShadow ? "on" : ""}`}
                onClick={() => void updateSettings({ screenshotPinShadow: !pinShadow })}
                type="button"
              >
                <span />
              </button>
            </div>
            <div className="settings-row">
              <div>
                <h2>选中后自动复制</h2>
                <p>划词或「选择所有文本」后自动复制；关闭时只选中，需要自己按 Ctrl+C</p>
              </div>
              <button
                aria-label="选中后自动复制"
                className={`switch ${pinAutoCopyText ? "on" : ""}`}
                onClick={() => void updateSettings({ screenshotPinAutoCopyText: !pinAutoCopyText })}
                type="button"
              >
                <span />
              </button>
            </div>
            <div className="settings-row">
              <div>
                <h2>历史保留数量</h2>
                <p>贴图历史存在截图数据目录，超出后自动删掉最旧的</p>
              </div>
              <div className="settings-inline">
                <CountPicker
                  align="end"
                  ariaLabel="贴图历史保留数量"
                  limits={WINDOW_PIN_LIMITS}
                  onChange={(value) => void updateSettings({ screenshotPinHistory: value })}
                  value={pinHistory}
                />
              </div>
            </div>
            <p className="settings-note">贴图窗口始终置顶：可拖动移动、拖边角缩放、滚轮缩放；右键或 Esc 关闭。</p>
          </div>
        ) : null}

        {activeTab === "save" ? (
          <div className="settings-section page-enter">
            {renderDirRow("manual")}
            {renderDirRow("quick")}
            <div className="settings-row stack">
              <div>
                <h2>文件名模板</h2>
                <p>可用占位符：$yyyy$ 年、$MM$ 月、$dd$ 日、$HH$ 时、$mm$ 分、$ss$ 秒；扩展名固定 .png</p>
                <p className="screenshot-template-preview">示例：{renderTemplatePreview(templateDraft || defaults?.fileTemplate || "")}</p>
              </div>
              <div className="settings-inline wide">
                <input
                  className="settings-input mono"
                  onBlur={commitTemplate}
                  onChange={(event) => setTemplateDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.currentTarget.blur();
                    }
                  }}
                  placeholder="Screenshot_$yyyy$-$MM$-$dd$_$HH$-$mm$-$ss$"
                  value={templateDraft}
                />
                {defaults ? (
                  <button
                    aria-label="恢复默认文件名模板"
                    className="icon-action"
                    disabled={template === defaults.fileTemplate}
                    onClick={() => void updateSettings({ screenshotFileTemplate: defaults.fileTemplate })}
                    type="button"
                  >
                    <RotateCcw size={13} />
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === "annotate" ? (
          <div className="settings-section page-enter">
            <div className="settings-row stack">
              <div>
                <h2>预设颜色</h2>
                <p>覆盖层工具栏的 8 个色块，点色块即可改色</p>
              </div>
              <div className="screenshot-palette">
                {palette.map((color, index) => (
                  <label className="screenshot-swatch" key={index} style={{ background: color }} title={color}>
                    <input
                      aria-label={`第 ${index + 1} 个标注颜色`}
                      onChange={(event) => updateColor(index, event.currentTarget.value)}
                      type="color"
                      value={color}
                    />
                  </label>
                ))}
                <button
                  className="secondary-action"
                  disabled={!defaults || defaults.palette.length !== palette.length}
                  onClick={() => defaults && void updateSettings({ screenshotPalette: defaults.palette })}
                  type="button"
                >
                  恢复默认
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === "hotkey" ? (
          <div className="settings-section hotkey-settings page-enter">
            <HotkeyRowEditor
              item={{ id: "screenshot", name: "截图", hotkey: currentHotkey, kind: currentHotkeyKind, error: currentHotkeyError }}
              onNotice={showNotice}
              others={hotkeyTargets}
              setSnapshot={setSnapshot}
            />
            {pinHotkeys.map((item) => (
              <HotkeyRowEditor
                key={item.id}
                item={{ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError }}
                onNotice={showNotice}
                others={hotkeyTargets}
                setSnapshot={setSnapshot}
              />
            ))}
            <p className="settings-note">停用截图后只能从托盘或主窗口进入截图；新快捷键不能与其它工具的快捷键冲突。</p>
          </div>
        ) : null}
      </section>

      {notice ? <HotkeyNoticeDialog closing={noticeClosing} notice={notice} onClose={closeNotice} /> : null}
    </section>
  );
}

/// 文件名模板预览：与 Rust 端 `render_file_name` 的占位符保持一致。
function renderTemplatePreview(template: string) {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const source = template.trim() || "Screenshot_$yyyy$-$MM$-$dd$_$HH$-$mm$-$ss$";
  const rendered = source
    .split("$yyyy$").join(String(now.getFullYear()))
    .split("$MM$").join(pad(now.getMonth() + 1))
    .split("$dd$").join(pad(now.getDate()))
    .split("$HH$").join(pad(now.getHours()))
    .split("$mm$").join(pad(now.getMinutes()))
    .split("$ss$").join(pad(now.getSeconds()));
  return rendered.toLowerCase().endsWith(".png") ? rendered : `${rendered}.png`;
}

function SettingsView({
  appHotkeys,
  coldStartupMs,
  devBuild,
  initialTab,
  settings,
  setAutoStartEnabled,
  setSnapshot,
  tools,
  updateChecker,
  updateSettings,
}: {
  appHotkeys: Tool[];
  coldStartupMs: number;
  devBuild: boolean;
  initialTab: SettingsTab;
  settings: AppSettings;
  setAutoStartEnabled: (enabled: boolean) => Promise<void>;
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tools: Tool[];
  updateChecker: ReturnType<typeof useUpdateChecker>;
  updateSettings: (patch: SettingsPatch) => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const experimentalAvailable = devBuild || settings.experimentalEnabled;
  const [titleDraft, setTitleDraft] = useState(settings.windowTitle);
  const [storagePathDraft, setStoragePathDraft] = useState(settings.storagePath);
  const [defaultStoragePath, setDefaultStoragePath] = useState("");
  const titleChanged = titleDraft.trim() !== settings.windowTitle;
  const titleResetVisible = titleDraft.trim() !== DEFAULT_TITLE || settings.windowTitle !== DEFAULT_TITLE;

  useEffect(() => setTitleDraft(settings.windowTitle), [settings.windowTitle]);
  useEffect(() => setStoragePathDraft(settings.storagePath), [settings.storagePath]);
  useEffect(() => setActiveTab(initialTab), [initialTab]);
  useEffect(() => {
    if (activeTab === "experimental" && !experimentalAvailable) {
      setActiveTab("general");
    }
  }, [activeTab, experimentalAvailable]);

  useEffect(() => {
    if (activeTab === "logs" && !settings.developerMode) {
      setActiveTab("general");
    }
  }, [activeTab, settings.developerMode]);
  useEffect(() => {
    void invoke<string>("get_default_storage_path")
      .then(setDefaultStoragePath)
      .catch(() => setDefaultStoragePath(""));
  }, []);

  function openStoragePath() {
    void invoke("open_storage_path", { storagePath: storagePathDraft });
  }

  async function changeStoragePath() {
    const selected = await open({
      defaultPath: storagePathDraft || defaultStoragePath || undefined,
      directory: true,
      multiple: false,
      title: "选择存储路径",
    });
    if (typeof selected === "string") {
      setStoragePathDraft(selected);
      void updateSettings({ storagePath: selected });
    }
  }

  function restoreDefaultStoragePath() {
    setStoragePathDraft("");
    void updateSettings({ storagePath: "" });
  }

  return (
    <>
      <header className="page-header settings-header">
        <div>
          <h1>设置</h1>
        </div>
      </header>
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        <SettingsTabButton active={activeTab === "general"} icon={<Monitor size={14} />} label="通用" onClick={() => setActiveTab("general")} />
        <SettingsTabButton active={activeTab === "hotkey"} icon={<Keyboard size={14} />} label="快捷键" onClick={() => setActiveTab("hotkey")} />
        {settings.developerMode ? (
          <SettingsTabButton active={activeTab === "logs"} icon={<Terminal size={14} />} label="控制台日志" onClick={() => setActiveTab("logs")} />
        ) : null}
        {experimentalAvailable ? (
          <SettingsTabButton active={activeTab === "experimental"} icon={<FlaskConical size={14} />} label="实验性功能" onClick={() => setActiveTab("experimental")} />
        ) : null}
        <SettingsTabButton active={activeTab === "about"} icon={<Info size={14} />} label="关于" onClick={() => setActiveTab("about")} />
      </div>

      <section className="settings-panel">
        {activeTab === "general" ? (
          <div className="settings-section page-enter">
            <div className="settings-row stack">
              <div>
                <h2>主窗口标题</h2>
                <p>显示在窗口标题栏的文字</p>
              </div>
              <div className="settings-inline">
                <input className="settings-input" value={titleDraft} onChange={(event) => setTitleDraft(event.target.value)} />
                {titleChanged ? (
                  <button className="primary-action" onClick={() => updateSettings({ windowTitle: titleDraft })} type="button">保存</button>
                ) : null}
                {titleResetVisible ? (
                  <button className="icon-action" aria-label="重置标题" onClick={() => updateSettings({ windowTitle: DEFAULT_TITLE })} type="button"><RefreshCw size={13} /></button>
                ) : null}
              </div>
            </div>
            <ToggleRow
              checked={!devBuild && settings.autoStart}
              description={devBuild ? "开发版固定关闭，不会注册系统开机自启，也不影响已安装版本的设置" : "登录 Windows 后自动启动；关闭时会同步取消自启"}
              disabled={devBuild}
              label="开机自启"
              onChange={(value) => setAutoStartEnabled(value)}
            />
            <ToggleRow
              checked={settings.silentStart}
              description="启动后只显示托盘图标，不弹出主窗口；可从托盘、主窗口快捷键或再次启动图标打开"
              label="静默启动"
              onChange={(value) => updateSettings({ silentStart: value })}
            />
            <ToggleRow
              checked={settings.mainWindowAlwaysOnTop}
              description="开启后主窗口会保持在其它窗口之上"
              label="主窗口始终置顶"
              onChange={(value) => updateSettings({ mainWindowAlwaysOnTop: value })}
            />
            <div className="settings-row">
              <div>
                <h2>主题模式</h2>
                <p>切换深色/浅色外观</p>
              </div>
              <SegmentedControl
                ariaLabel="主题模式"
                className="theme-segmented"
                onChange={(theme) => updateSettings({ theme })}
                options={[
                  { value: "system" as ThemeMode, label: <><Monitor size={13} />跟随系统</> },
                  { value: "light" as ThemeMode, label: <><Sun size={13} />浅色</> },
                  { value: "dark" as ThemeMode, label: <><Moon size={13} />深色</> },
                ]}
                value={settings.theme}
              />
            </div>
            <div className="settings-row">
              <div>
                <h2>关闭应用时</h2>
                <p>点击关闭按钮的行为</p>
              </div>
              <select className="settings-select" value={settings.closeBehavior} onChange={(event) => updateSettings({ closeBehavior: event.target.value as CloseBehavior })}>
                <option value="quit">直接退出</option>
                <option value="tray">缩小到托盘</option>
              </select>
            </div>
            <ToggleRow
              checked={devBuild ? true : settings.developerMode}
              description={devBuild ? "开发版固定开启，用于显示诊断日志与开发辅助入口" : "后续用于显示诊断日志与开发辅助入口"}
              disabled={devBuild}
              label="开发者模式"
              onChange={(value) => updateSettings({ developerMode: value })}
            />
            <ToggleRow
              checked={devBuild ? true : settings.experimentalEnabled}
              description={devBuild ? "开发版固定开启，用于显示实验性功能标签页" : "开启后设置页会多出「实验性功能」标签页，用于试验中的功能"}
              disabled={devBuild}
              label="实验性功能"
              onChange={(value) => updateSettings({ experimentalEnabled: value })}
            />
            <div className={`settings-row stack${devBuild ? " is-locked" : ""}`}>
              <div>
                <h2>存储路径</h2>
                <p>{devBuild ? "开发版固定使用应用配置目录，避免测试数据写到别处" : defaultStoragePath ? `默认目录：${defaultStoragePath}` : "默认使用应用配置目录；可打开当前目录或恢复默认"}</p>
              </div>
              <div className="settings-inline wide">
                <input className="settings-input mono" placeholder="默认应用配置目录" readOnly value={storagePathDraft} />
                <button className="secondary-action icon-text-action" disabled={devBuild} onClick={() => void changeStoragePath()} type="button"><FolderOpen size={13} />更改</button>
                <button className="secondary-action" onClick={openStoragePath} type="button">打开</button>
                {!devBuild && settings.storagePath ? (
                  <button className="icon-action" aria-label="恢复默认存储路径" onClick={restoreDefaultStoragePath} type="button"><RotateCcw size={13} /></button>
                ) : null}
              </div>
            </div>

          </div>
        ) : null}

        {activeTab === "hotkey" ? (
          <HotkeySettings appHotkeys={appHotkeys} setSnapshot={setSnapshot} tools={tools} />
        ) : null}

        {activeTab === "logs" ? <DebugLogPanel /> : null}

        {activeTab === "experimental" ? <ExperimentalIconsPanel /> : null}

        {activeTab === "about" ? (
          <AboutSettingsPanel coldStartupMs={coldStartupMs} settings={settings} updateChecker={updateChecker} updateSettings={updateSettings} />
        ) : null}
      </section>
    </>
  );
}

/// 实验性功能：图标绘制（路径数据），由「实验性功能」开关控制是否可见。
const EXPERIMENTAL_ICON_NAMES: Array<[string, string]> = [
  ["keyboard", "键盘"],
  ["copy", "复制"],
  ["paste", "粘贴"],
  ["cut", "剪切"],
  ["select_all", "全选"],
  ["save", "保存"],
  ["find", "查找"],
  ["undo", "撤销"],
  ["redo", "重做"],
  ["pin", "贴图"],
  ["pin_top", "窗口置顶"],
  ["close_all", "关闭全部"],
  ["eye", "隐藏/显示"],
  ["pointer", "鼠标穿透"],
  ["window", "主窗口"],
  ["clipboard", "剪贴板"],
  ["camera", "截图"],
];

type ExperimentalSnapshot = {
  available: boolean;
  icons: Record<string, string>;
};

/// 把路径数据采样成折线（与后端 `native_tip::sample_path` 同一套规则：M/L/H/V/C/Z，24×24 视图框）。
function sampleIconPath(data: string): Array<Array<[number, number]>> {
  const tokens: Array<string | number> = [];
  let buffer = "";
  const flush = () => {
    const value = Number.parseFloat(buffer);
    if (Number.isFinite(value)) {
      tokens.push(value);
    }
    buffer = "";
  };
  for (const ch of data) {
    if (/[a-zA-Z]/.test(ch)) {
      flush();
      tokens.push(ch);
    } else if (/[0-9.+-]/.test(ch)) {
      buffer += ch;
    } else {
      flush();
    }
  }
  flush();

  const polylines: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let command = "M";
  let cursor = 0;
  const num = (index: number) => {
    const value = tokens[index];
    return typeof value === "number" ? value : null;
  };

  let guard = 0;
  while (cursor < tokens.length && guard < 4096) {
    guard += 1;
    const token = tokens[cursor];
    if (typeof token === "string") {
      command = token;
      cursor += 1;
    }
    const relative = command === command.toLowerCase();
    const upper = command.toUpperCase();
    if (upper === "M") {
      const nx = num(cursor);
      const ny = num(cursor + 1);
      if (nx === null || ny === null) {
        break;
      }
      cursor += 2;
      const px = relative ? x + nx : nx;
      const py = relative ? y + ny : ny;
      if (current.length) {
        polylines.push(current);
        current = [];
      }
      current.push([px, py]);
      x = px;
      y = py;
      startX = px;
      startY = py;
      command = relative ? "l" : "L";
    } else if (upper === "L") {
      const nx = num(cursor);
      const ny = num(cursor + 1);
      if (nx === null || ny === null) {
        break;
      }
      cursor += 2;
      const px = relative ? x + nx : nx;
      const py = relative ? y + ny : ny;
      current.push([px, py]);
      x = px;
      y = py;
    } else if (upper === "H") {
      const nx = num(cursor);
      if (nx === null) {
        break;
      }
      cursor += 1;
      x = relative ? x + nx : nx;
      current.push([x, y]);
    } else if (upper === "V") {
      const ny = num(cursor);
      if (ny === null) {
        break;
      }
      cursor += 1;
      y = relative ? y + ny : ny;
      current.push([x, y]);
    } else if (upper === "C") {
      const values = [0, 1, 2, 3, 4, 5].map((offset) => num(cursor + offset));
      if (values.some((value) => value === null)) {
        break;
      }
      cursor += 6;
      const [x1, y1, x2, y2, x3, y3] = values as number[];
      const ax = relative ? x + x1 : x1;
      const ay = relative ? y + y1 : y1;
      const bx = relative ? x + x2 : x2;
      const by = relative ? y + y2 : y2;
      const cx2 = relative ? x + x3 : x3;
      const cy2 = relative ? y + y3 : y3;
      const steps = 16;
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps;
        const mt = 1 - t;
        current.push([
          mt ** 3 * x + 3 * mt ** 2 * t * ax + 3 * mt * t ** 2 * bx + t ** 3 * cx2,
          mt ** 3 * y + 3 * mt ** 2 * t * ay + 3 * mt * t ** 2 * by + t ** 3 * cy2,
        ]);
      }
      x = cx2;
      y = cy2;
    } else if (upper === "Z") {
      if (current.length) {
        current.push([startX, startY]);
        polylines.push(current);
        current = [];
      }
      x = startX;
      y = startY;
    } else {
      cursor += 1;
    }
  }
  if (current.length) {
    polylines.push(current);
  }
  return polylines;
}

function ExperimentalIconsPanel() {
  const [snapshot, setSnapshot] = useState<ExperimentalSnapshot | null>(null);
  const [name, setName] = useState("copy");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    void invoke<ExperimentalSnapshot>("experimental_snapshot")
      .then(setSnapshot)
      .catch(() => setSnapshot({ available: false, icons: {} }));
  }, []);

  useEffect(() => {
    if (!snapshot) {
      return;
    }
    setDraft(snapshot.icons[name] ?? "");
  }, [name, snapshot]);

  // 预览：24×24 视图框，只描边不填充；配色跟随主题（底色、网格、线条都取 CSS 变量）。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const styles = getComputedStyle(canvas);
    const background = styles.getPropertyValue("--panel-bg").trim() || "#ffffff";
    const gridColor = styles.getPropertyValue("--soft-border").trim() || "rgba(0,0,0,0.08)";
    const ink = styles.getPropertyValue("--primary").trim() || "#2b63e8";
    const size = canvas.width;
    const scale = size / 24;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (let i = 1; i < 24; i += 1) {
      ctx.beginPath();
      ctx.moveTo(i * scale, 0);
      ctx.lineTo(i * scale, size);
      ctx.moveTo(0, i * scale);
      ctx.lineTo(size, i * scale);
      ctx.stroke();
    }
    const polylines = sampleIconPath(draft);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const polyline of polylines) {
      if (polyline.length < 2) {
        continue;
      }
      ctx.beginPath();
      polyline.forEach(([px, py], index) => {
        if (index === 0) {
          ctx.moveTo(px * scale, py * scale);
        } else {
          ctx.lineTo(px * scale, py * scale);
        }
      });
      ctx.stroke();
    }
  }, [draft]);

  if (!snapshot?.available) {
    return null;
  }

  async function save(next: Record<string, string>) {
    setBusy(true);
    try {
      const updated = await invoke<ExperimentalSnapshot>("experimental_set_icons", { icons: next });
      setSnapshot(updated);
      setMessage("已保存，下一次弹提示时生效");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-row stack experimental-icons">
      <div>
        <h2>实验性功能 · 图标绘制</h2>
        <p>用路径数据（24×24 视图框，支持 M/L/H/V/C/Z）自定义快捷键提示的图标；需先在「通用」里打开「实验性功能」。</p>
      </div>
      <div className="experimental-icons-body">
        <div className="experimental-icons-side">
          <select
            className="settings-select"
            onChange={(event) => setName(event.target.value)}
            value={name}
          >
            {EXPERIMENTAL_ICON_NAMES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}（{value}）{snapshot.icons[value] ? " · 已覆盖" : ""}
              </option>
            ))}
          </select>
          <textarea
            className="settings-input mono experimental-icons-path"
            onChange={(event) => setDraft(event.target.value)}
            placeholder="例：M6 6 L18 6 L18 18 L6 18 Z"
            spellCheck={false}
            value={draft}
          />
          <div className="settings-inline">
            <button
              className="primary-action"
              disabled={busy || !draft.trim()}
              onClick={() => void save({ ...snapshot.icons, [name]: draft.trim() })}
              type="button"
            >
              保存
            </button>
            <button
              className="secondary-action"
              disabled={busy || !snapshot.icons[name]}
              onClick={() => {
                const next = { ...snapshot.icons };
                delete next[name];
                void save(next);
              }}
              type="button"
            >
              恢复内置
            </button>
            <button
              className="secondary-action"
              disabled={busy}
              onClick={() => {
                const text = JSON.stringify(snapshot.icons, null, 2);
                void navigator.clipboard.writeText(text).then(() => setMessage("已复制全部图标 JSON"));
              }}
              type="button"
            >
              复制全部
            </button>
          </div>
          {message ? <p className="experimental-icons-message">{message}</p> : null}
          <details className="experimental-icons-guide">
            <summary>使用说明（怎么画路径）</summary>
            <div className="experimental-icons-guide-body">
              <p><strong>画布</strong>：24×24 视图框，左上角是 (0,0)，x 向右、y 向下。建议图形画在 4–20 之间，会自动缩放进图标托盘。</p>
              <p><strong>命令</strong>（大写=绝对坐标，小写=相对上一个点）：</p>
              <ul>
                <li><code>M x y</code> 起点（开始新的一段）</li>
                <li><code>L x y</code> 直线到该点</li>
                <li><code>H x</code> 水平线、<code>V y</code> 垂直线</li>
                <li><code>C x1 y1 x2 y2 x y</code> 三次贝塞尔（画曲线/圆用）</li>
                <li><code>Z</code> 闭合回起点</li>
              </ul>
              <p><strong>规则</strong>：只描边不填充；线宽由软件统一控制；颜色跟随主题；不支持弧线 <code>A</code> 与二次曲线 <code>Q</code>。</p>
              <p><strong>示例</strong>（直接粘进输入框）：</p>
              <pre>{`方框：M6 6 L18 6 L18 18 L6 18 Z
勾：M6 12 L10 16 L18 7
箭头：M5 12 H19 M13 6 L19 12 L13 18
圆：M12 5 C15.9 5 19 8.1 19 12 C19 15.9 15.9 19 12 19 C8.1 19 5 15.9 5 12 C5 8.1 8.1 5 12 5 Z`}</pre>
              <p><strong>生效</strong>：点「保存」后，下一次弹出快捷键提示时使用；「恢复内置」退回原图标。</p>
            </div>
          </details>
        </div>
        <canvas className="experimental-icons-preview" height={240} ref={canvasRef} width={240} />
      </div>
    </div>
  );
}

function SettingsTabButton({ active, icon, label, onClick }: { active: boolean; icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button className={`settings-tab ${active ? "active" : ""}`} onClick={onClick} role="tab" type="button">
      {icon}
      <span>{label}</span>
    </button>
  );
}

/// 快捷键行目标：任意可配置全局快捷键的条目（工具或软件级动作）。
type HotkeyRowTarget = {
  id: string;
  name: string;
  hotkey: string;
  kind: HotkeyKind;
  /** 非空表示该快捷键当前不可用（被其它程序占用 / 与其它功能配置冲突）。 */
  error: string | null;
};

/// 单次触发的规范化标识：跨触发类型判重用（与后端 `trigger_identity` 同口径）。
function hotkeyTriggerIdentity(kind: HotkeyKind, hotkey: string) {
  const value = hotkey.trim().toUpperCase();
  if (!value) {
    return "";
  }
  return kind === "listen" ? canonicalListenKeyToken(value) : normalizeHotkeyDraft(value);
}

/// 触发类型的外显名称：单个切换按钮显示当前类型，点击切到另一个。
function hotkeyKindLabel(kind: HotkeyKind) {
  return kind === "listen" ? "键鼠监听" : "全局热键";
}

/// 全局热键的「单个功能键」：F1–F24 可以不带修饰键。
function isFunctionKeyToken(value: string) {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(value.trim().toUpperCase());
}

/// 切换触发类型前的确认框：明确说明会清空当前键值。
///
/// 整块遮罩与所有按钮都在 `mousedown` 时 `preventDefault`：确认框出现在录制态之上，
/// 一旦焦点从录制框移开就会触发「失焦即校验保存并退出编辑」。
function HotkeyKindConfirmDialog({
  closing,
  hotkey,
  kind,
  name,
  onCancel,
  onConfirm,
}: {
  closing: boolean;
  hotkey: string;
  kind: HotkeyKind;
  name: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const stopFocusLoss = (event: React.MouseEvent) => event.preventDefault();
  return createPortal(
    <div
      className={`dialog-backdrop ${closing ? "closing" : ""}`}
      onClick={onCancel}
      onMouseDown={stopFocusLoss}
    >
      <section
        aria-label="切换触发类型"
        aria-modal="true"
        className={`update-dialog ${closing ? "closing" : ""}`}
        onClick={(event) => event.stopPropagation()}
        onMouseDown={stopFocusLoss}
        role="dialog"
      >
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><Info size={16} /></div>
          <div>
            <h2>切换为{kind === "listen" ? "键鼠监听" : "全局热键"}？</h2>
            <p>
              {name} 当前的键值
              <strong>{hotkey ? ` ${formatHotkeyForDisplay(hotkey)} ` : "（未配置）"}</strong>
              会被清空，切换后需要重新录制。
            </p>
          </div>
        </header>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onCancel} onMouseDown={stopFocusLoss} type="button">取消</button>
          <button className="primary-action" onClick={onConfirm} onMouseDown={stopFocusLoss} type="button">清空并切换</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

/// 单个快捷键编辑行：录制、格式校验、冲突检查、保存与停用。
/// 全局设置、截图工具页与各工具自带设置页共用，新增带快捷键的工具只需再渲染一行。
/// `hideTitle` 用于「已经有标题」的紧凑工具栏，只渲染控件部分。
function HotkeyRowEditor({
  hideTitle = false,
  item,
  onNotice,
  others,
  setSnapshot,
}: {
  hideTitle?: boolean;
  item: HotkeyRowTarget;
  onNotice: (notice: HotkeyNotice) => void;
  others: HotkeyRowTarget[];
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<CaptureHotkeyDraft>({ display: "", value: "" });
  const [pendingKind, setPendingKind] = useState<HotkeyKind | null>(null);
  const [pendingClosing, setPendingClosing] = useState(false);
  const boxRef = useRef<HTMLButtonElement | null>(null);
  const pendingKindRef = useRef<HotkeyKind | null>(null);
  // 单按钮切换：点击后切到另一种触发类型。
  const otherKind: HotkeyKind = item.kind === "global" ? "listen" : "global";

  useEffect(() => {
    pendingKindRef.current = pendingKind;
  }, [pendingKind]);

  // 进入录制态后把焦点移到录制框，失焦即触发校验保存。
  useEffect(() => {
    if (editing) {
      boxRef.current?.focus();
    }
  }, [editing]);

  // 键鼠监听录制态：WebView 的 mousedown 收不到 XBUTTON，走后端临时钩子把鼠标侧键回传。
  // 只在「监听类型 + 录制态」开这个通道，退出录制或切回全局热键即关闭。
  useEffect(() => {
    if (!editing || item.kind !== "listen") {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void invoke("begin_hotkey_capture").catch((reason) => {
      onNotice({ phase: "error", title: "键鼠监听启动失败", message: String(reason), detail: { kind: "plain-error" } });
    });
    void listen<string>("hotkey-captured", (event) => {
      if (disposed || pendingKindRef.current) {
        return;
      }
      setDraft({ display: formatHotkeyForDisplay(event.payload), value: event.payload });
    }).then((dispose) => {
      unlisten = dispose;
    });
    return () => {
      disposed = true;
      unlisten?.();
      void invoke("end_hotkey_capture").catch(() => {});
    };
  }, [editing, item.kind]);

  async function startEditing() {
    setEditing(true);
    setDraft({ display: "", value: "" });
    try {
      await invoke("suspend_tool_hotkeys");
    } catch (reason) {
      onNotice({ phase: "error", title: "快捷键监听失败", message: String(reason) });
    }
  }

  /// 退出录制并恢复注册；返回恢复失败的原因，成功为 null。
  async function stopEditing(): Promise<string | null> {
    setEditing(false);
    setDraft({ display: "", value: "" });
    try {
      await invoke("resume_tool_hotkeys");
      return null;
    } catch (reason) {
      return String(reason);
    }
  }

  function captureHotkey(event: React.KeyboardEvent<HTMLElement>) {
    event.preventDefault();
    if (pendingKindRef.current) {
      return;
    }
    const key = normalizeKeyboardKey(event.key);
    if (!key) {
      return;
    }
    if (item.kind === "listen") {
      // 监听型只认单个按键：修饰键不参与（按住 Ctrl 再按 A 记录的是 A）。
      const token = canonicalListenKeyToken(key);
      if (!token) {
        return;
      }
      setDraft({ display: formatHotkeyForDisplay(token), value: token });
      return;
    }
    const modifiers = [
      event.ctrlKey ? "CTRL" : "",
      event.altKey ? "ALT" : "",
      event.shiftKey ? "SHIFT" : "",
      event.metaKey ? "WIN" : "",
    ].filter(Boolean);
    // 全局热键只接受「组合键」或「单个功能键 F1–F24」，其余单键直接忽略。
    if (modifiers.length === 0 && !isFunctionKeyToken(key)) {
      return;
    }
    const parts = [...modifiers, key];
    // 录制态也走同一套外显口径（Ctrl+Alt+K），存储值仍是 normalize_hotkey 的大写形式。
    setDraft({
      display: formatHotkeyForDisplay(parts.join("+")),
      value: parts.join("+").replace(/\bWIN\b/g, "SUPER"),
    });
  }

  async function saveHotkey() {
    if (!editing) {
      return;
    }
    // 监听型的单键值本身就是规范化标识，不能再按 '+' 拆分。
    const normalized = item.kind === "listen"
      ? draft.value.trim().toUpperCase()
      : normalizeHotkeyDraft(draft.value);
    if (!normalized) {
      await stopEditing();
      return;
    }
    const validationError = item.kind === "listen"
      ? validateListenKeyDraft(normalized)
      : validateHotkeyDraft(normalized);
    if (validationError) {
      onNotice({ phase: "error", title: "快捷键格式不正确", message: validationError, detail: { kind: "plain-error" } });
      await stopEditing();
      return;
    }
    // 跨类型也要判重：全局 F12 与监听 F12 是同一个物理键。
    const candidate = hotkeyTriggerIdentity(item.kind, normalized);
    const conflict = others.find(
      (other) => other.id !== item.id && hotkeyTriggerIdentity(other.kind, other.hotkey) === candidate,
    );
    if (conflict) {
      onNotice({
        phase: "error",
        title: "快捷键冲突",
        message: `快捷键 ${formatHotkeyForDisplay(normalized)} 已被 ${conflict.name} 使用。`,
        detail: { kind: "conflict", hotkey: formatHotkeyForDisplay(normalized), toolName: conflict.name },
      });
      await stopEditing();
      return;
    }
    try {
      const nextSnapshot = await invoke<AppSnapshot>("set_tool_hotkey", { hotkey: normalized, toolId: item.id });
      setSnapshot(nextSnapshot);
      const resumeError = await stopEditing();
      if (resumeError) {
        onNotice({
          phase: "error",
          title: "快捷键注册失败",
          message: `${item.name} 的快捷键已保存，但恢复注册失败：${resumeError}`,
          detail: { kind: "plain-error" },
        });
        return;
      }
      onNotice({ phase: "success", title: "快捷键已保存", message: `${item.name} 已更新为 ${formatHotkeyForDisplay(normalized)}。` });
    } catch (reason) {
      onNotice({ phase: "error", title: "快捷键注册失败", message: String(reason), detail: { kind: "plain-error" } });
      await stopEditing();
    }
  }

  async function clearHotkey() {
    if (editing) {
      await stopEditing();
    }
    try {
      const nextSnapshot = await invoke<AppSnapshot>("clear_tool_hotkey", { toolId: item.id });
      setSnapshot(nextSnapshot);
      onNotice({ phase: "success", title: "快捷键已停用", message: `${item.name} 不再使用快捷键。` });
    } catch (reason) {
      onNotice({ phase: "error", title: "快捷键停用失败", message: String(reason), detail: { kind: "plain-error" } });
    }
  }

  /// 切换触发类型：已有键值时先确认（会清空），无键值时直接切换；两种都保持录制态。
  function requestKindSwitch(nextKind: HotkeyKind) {
    if (!editing || pendingKindRef.current || nextKind === item.kind) {
      return;
    }
    if (!item.hotkey) {
      void applyKindSwitch(nextKind);
      return;
    }
    setPendingKind(nextKind);
  }

  async function applyKindSwitch(nextKind: HotkeyKind) {
    try {
      const nextSnapshot = await invoke<AppSnapshot>("set_tool_hotkey_kind", { kind: nextKind, toolId: item.id });
      setSnapshot(nextSnapshot);
      setDraft({ display: "", value: "" });
      // 控件与确认框都在 mousedown 时 preventDefault，录制框本应保持焦点；这里再兜一次底。
      boxRef.current?.focus();
    } catch (reason) {
      onNotice({ phase: "error", title: "触发类型切换失败", message: String(reason), detail: { kind: "plain-error" } });
    }
  }

  function closeKindDialog() {
    setPendingClosing(true);
    window.setTimeout(() => {
      setPendingKind(null);
      setPendingClosing(false);
    }, 170);
  }

  function confirmKindSwitch() {
    const nextKind = pendingKind;
    if (!nextKind) {
      return;
    }
    closeKindDialog();
    void applyKindSwitch(nextKind);
  }

  // 空键值不可能“被占用/冲突”：即使拿到陈旧数据也不显示红色态。
  const errorText = !editing && item.hotkey ? item.error : null;

  return (
    <div className={hideTitle ? "hotkey-inline-controls" : "settings-row hotkey-row"}>
      {hideTitle ? null : (
        <div>
          <h2>{item.name}</h2>
        </div>
      )}
      <div className="hotkey-controls">
        <div className="hotkey-kind" onMouseDown={(event) => event.preventDefault()}>
          <button
            aria-label={`${item.name}触发类型：${hotkeyKindLabel(item.kind)}，点击切换为${hotkeyKindLabel(otherKind)}`}
            className="hotkey-kind-toggle"
            disabled={!editing}
            onClick={() => requestKindSwitch(otherKind)}
            onMouseDown={(event) => event.preventDefault()}
            title={editing ? `切换为${hotkeyKindLabel(otherKind)}` : "进入编辑后可切换触发类型"}
            type="button"
          >
            {hotkeyKindLabel(item.kind)}
          </button>
        </div>
        <button
          ref={boxRef}
          aria-label={`${item.name}快捷键`}
          className={`hotkey-box ${editing ? "recording" : ""} ${!editing && !item.hotkey ? "empty" : ""} ${errorText ? "error" : ""}`}
          data-hotkey-capture={editing ? "true" : undefined}
          onBlur={() => void saveHotkey()}
          onKeyDown={captureHotkey}
          tabIndex={editing ? 0 : -1}
          title={errorText ?? (item.kind === "listen" ? "键鼠监听：按任意单键或鼠标侧键" : "全局热键：组合键或单个 F1–F24")}
          type="button"
        >
          {editing
            ? (draft.display || "按下快捷键")
            : (item.hotkey ? formatHotkeyForDisplay(item.hotkey) : "未配置快捷键")}
        </button>
        {editing ? (
          <button
            aria-label={`删除${item.name}快捷键`}
            className="secondary-action hotkey-icon-action danger-action"
            onClick={() => void clearHotkey()}
            onMouseDown={(event) => event.preventDefault()}
            title="删除快捷键"
            type="button"
          >
            <Trash2 size={14} />
          </button>
        ) : (
          <button
            aria-label={`编辑${item.name}快捷键`}
            className="secondary-action hotkey-icon-action"
            onClick={() => void startEditing()}
            title="编辑快捷键"
            type="button"
          >
            <Pencil size={14} />
          </button>
        )}
      </div>
      {pendingKind ? (
        <HotkeyKindConfirmDialog
          closing={pendingClosing}
          hotkey={item.hotkey}
          kind={pendingKind}
          name={item.name}
          onCancel={closeKindDialog}
          onConfirm={confirmKindSwitch}
        />
      ) : null}
    </div>
  );
}

/// 数量档位选择器：默认显示当前值，悬停/聚焦展开档位，支持拖动滑块与点选。
/// 窗口置顶「最大数量」与截图「历史保留数量」共用同一实现。
function CountPicker({
  align = "center",
  ariaLabel,
  limits,
  onChange,
  value,
}: {
  align?: "center" | "end";
  ariaLabel: string;
  limits: readonly number[];
  onChange: (value: number) => void;
  value: number;
}) {
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const foundIndex = limits.indexOf(value);
  // 历史值可能不在档位上（旧输入框允许 1–100），定位到最近的档位，但显示保持真实值。
  const activeIndex = foundIndex >= 0
    ? foundIndex
    : limits.reduce((best, limit, index) => Math.abs(limit - value) < Math.abs(limits[best] - value) ? index : best, 0);

  function indexAt(clientX: number) {
    const rect = optionsRef.current?.getBoundingClientRect();
    if (!rect) {
      return 0;
    }
    return Math.max(0, Math.min(limits.length - 1, Math.floor(((clientX - rect.left) / rect.width) * limits.length)));
  }

  return (
    <div className={`window-pinner-limit-stage ${align === "end" ? "align-end" : ""}`}>
      <div className="window-pinner-limit-picker" aria-label={`${ariaLabel}，当前 ${value}`} tabIndex={0}>
        <strong>{value}</strong>
        <div className="window-pinner-limit-options" ref={optionsRef}>
          <span
            className={`window-pinner-limit-slider ${dragIndex !== null ? "dragging" : ""}`}
            onPointerCancel={() => setDragIndex(null)}
            onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragIndex(indexAt(event.clientX)); }}
            onPointerMove={(event) => { if (dragIndex !== null) setDragIndex(indexAt(event.clientX)); }}
            onPointerUp={(event) => {
              if (dragIndex === null) {
                return;
              }
              const index = indexAt(event.clientX);
              setDragIndex(null);
              event.currentTarget.releasePointerCapture(event.pointerId);
              onChange(limits[index]);
            }}
            style={{ transform: `translateX(${(dragIndex ?? activeIndex) * 100}%)` }}
          >
            {dragIndex !== null ? limits[dragIndex] : value}
          </span>
          {limits.map((limit) => (
            <button
              aria-pressed={value === limit}
              className={value === limit ? "active" : ""}
              key={limit}
              onClick={(event) => { event.currentTarget.blur(); onChange(limit); }}
              type="button"
            >
              {limit}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function HotkeySettings({
  appHotkeys,
  setSnapshot,
  tools,
}: {
  appHotkeys: Tool[];
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tools: Tool[];
}) {
  const [notice, setNotice] = useState<HotkeyNotice | null>(null);
  const [noticeClosing, setNoticeClosing] = useState(false);
  const appItems = appHotkeys
    .filter((item) => item.supportsHotkey && !PIN_HOTKEY_IDS.includes(item.id))
    .map((item) => ({ ...item, group: "app" as const, displayName: item.name }));
  // 截图与剪贴板的快捷键已迁到各自工具页/设置页；这里保留它们只为冲突检查。
  const toolItems = tools
    .filter((tool) => tool.supportsHotkey && tool.id !== "screenshot")
    .map((tool) => ({ ...tool, group: "tool" as const, displayName: hotkeyFeatureName(tool) }));
  const conflictTargets: HotkeyRowTarget[] = [...appItems, ...toolItems].map(toHotkeyRowTarget);
  const groups: Array<{ id: string; title: string; description: string; items: HotkeyItem[] }> = [
    { id: "app", title: "软件", description: "控制主程序窗口与全局行为", items: appItems },
    ...toolItems
      .filter((item) => item.id !== "clipboard" && item.id !== "window_pinner")
      .map((item) => ({
        id: item.id,
        title: item.name,
        description: `${item.name} 的快捷功能`,
        items: [item],
      })),
  ].filter((group) => group.items.length > 0);

  function showNotice(nextNotice: HotkeyNotice) {
    setNoticeClosing(false);
    setNotice(nextNotice);
  }

  function closeNotice() {
    setNoticeClosing(true);
    window.setTimeout(() => {
      setNotice(null);
      setNoticeClosing(false);
    }, 180);
  }

  return (
    <div className="settings-section hotkey-settings page-enter">
      {groups.map((group) => (
        <section className="hotkey-group" key={group.id}>
          <header className="hotkey-group-header">
            <div>
              <h2>{group.title}</h2>
              <p>{group.description}</p>
            </div>
          </header>
          {group.items.map((tool) => (
            <HotkeyRowEditor
              key={tool.id}
              item={toHotkeyRowTarget(tool)}
              onNotice={showNotice}
              others={conflictTargets}
              setSnapshot={setSnapshot}
            />
          ))}
        </section>
      ))}
      <p className="settings-note">点击捕获框后直接按下组合键；删除后该功能不再响应全局快捷键，可随时重新编辑启用。</p>
      {notice ? <HotkeyNoticeDialog closing={noticeClosing} notice={notice} onClose={closeNotice} /> : null}
    </div>
  );
}

function hotkeyFeatureName(tool: Tool) {
  return ({
    clipboard: "剪贴板快捷弹窗",
  } as Record<string, string>)[tool.id] ?? `${tool.name}快捷入口`;
}

/// 把全局设置里的条目转换成快捷键行的展示/冲突信息。
function toHotkeyRowTarget(item: HotkeyItem): HotkeyRowTarget {
  return {
    id: item.id,
    name: item.displayName,
    hotkey: item.hotkey,
    kind: item.hotkeyKind,
    error: item.hotkeyError,
  };
}

function TimerReorderCard({
  timer,
  className,
  title,
  isDragging,
  dragConstraints,
  onCardClick,
  onDragStart,
  onDragEnd,
  children,
}: {
  timer: TimerEntry;
  className: string;
  title: string;
  isDragging: boolean;
  dragConstraints: RefObject<HTMLElement | null>;
  onCardClick: () => void;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  children: (startDrag: (event: ReactPointerEvent<HTMLSpanElement>) => void) => React.ReactNode;
}) {
  const dragControls = useDragControls();

  function startDrag(event: ReactPointerEvent<HTMLSpanElement>) {
    event.preventDefault();
    event.stopPropagation();
    dragControls.start(event);
  }

  return (
    <Reorder.Item
      as="div"
      className={`timer-reorder-item ${isDragging ? "dragging" : ""}`}
      dragControls={dragControls}
      dragConstraints={dragConstraints}
      dragElastic={0.02}
      dragListener={false}
      dragMomentum={false}
      layout="position"
      onDragEnd={onDragEnd}
      onDragStart={() => onDragStart(timer.id)}
      transition={isDragging ? TIMER_DRAG_TRANSITION : TIMER_LAYOUT_TRANSITION}
      value={timer.id}
    >
      <article className={className} onClick={onCardClick} title={title}>
        {children(startDrag)}
      </article>
    </Reorder.Item>
  );
}

function WindowPinnerToolPage({ appHotkeys, setAppSnapshot, tool, tools }: {
  appHotkeys: Tool[];
  setAppSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tool: Tool;
  tools: Tool[];
}) {
  const [snapshot, setSnapshot] = useState<WindowPinnerSnapshot | null>(null);
  const [hotkeyNotice, setHotkeyNotice] = useState<HotkeyNotice | null>(null);
  const [hotkeyNoticeClosing, setHotkeyNoticeClosing] = useState(false);
  const { pushToast } = useToastQueue();
  // 快捷键已迁到本页工具栏，需读实时 tools 才能在保存后立即刷新。
  const currentHotkey = tools.find((item) => item.id === "window_pinner")?.hotkey ?? tool.hotkey;
  const currentHotkeyKind = tools.find((item) => item.id === "window_pinner")?.hotkeyKind ?? tool.hotkeyKind;
  const currentHotkeyError = tools.find((item) => item.id === "window_pinner")?.hotkeyError ?? null;
  const hotkeyTargets: HotkeyRowTarget[] = [
    ...appHotkeys
      .filter((item) => item.supportsHotkey)
      .map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
    ...tools
      .filter((item) => item.supportsHotkey && item.id !== "window_pinner")
      .map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
  ];

  function showHotkeyNotice(nextNotice: HotkeyNotice) {
    setHotkeyNoticeClosing(false);
    setHotkeyNotice(nextNotice);
  }

  function closeHotkeyNotice() {
    setHotkeyNoticeClosing(true);
    window.setTimeout(() => {
      setHotkeyNotice(null);
      setHotkeyNoticeClosing(false);
    }, 180);
  }
  const refresh = useCallback(async () => {
    const next = await invoke<WindowPinnerSnapshot>("window_pinner_get_snapshot");
    setSnapshot(next);
  }, []);

  useEffect(() => {
    void refresh();
    let disposeChanged: (() => void) | undefined;
    let disposeError: (() => void) | undefined;
    void listen<WindowPinnerAction>("window-pinner-changed", ({ payload }) => {
      setSnapshot(payload.snapshot);
      pushToast(payload.message);
    }).then((dispose) => { disposeChanged = dispose; });
    void listen<string>("window-pinner-error", ({ payload }) => pushToast(payload)).then((dispose) => { disposeError = dispose; });
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => { window.clearInterval(timer); disposeChanged?.(); disposeError?.(); };
  }, [pushToast, refresh]);

  async function saveMaxPins(value: number) {
    const previous = snapshot;
    setSnapshot((current) => current ? { ...current, maxPins: value } : current);
    try {
      setSnapshot(await invoke<WindowPinnerSnapshot>("window_pinner_set_max_pins", { maxPins: value }));
      pushToast("最大置顶数量已保存");
    } catch (error) { setSnapshot(previous); pushToast(String(error)); }
  }

  async function unpin(hwnd: number) {
    setSnapshot(await invoke<WindowPinnerSnapshot>("window_pinner_unpin", { hwnd }));
    pushToast("已取消窗口置顶");
  }

  async function unpinAll() {
    setSnapshot(await invoke<WindowPinnerSnapshot>("window_pinner_unpin_all"));
    pushToast("已取消全部窗口置顶");
  }

  return (
    <section className="tool-page window-pinner-page">
      <header className="window-pinner-header">
        <div className="window-pinner-heading"><span className="window-pinner-title-icon"><Pin size={18} /></span><div><h1>窗口置顶</h1><p>按快捷键切换当前外部窗口的置顶状态。</p></div></div>
        <div className="window-pinner-count"><strong>{snapshot?.windows.length ?? 0}</strong><span>/ {snapshot?.maxPins ?? 10}</span></div>
      </header>
      <div className="window-pinner-toolbar">
        <span className="window-pinner-hotkey">快捷键
          <HotkeyRowEditor
            hideTitle
            item={{ id: "window_pinner", name: "窗口置顶", hotkey: currentHotkey, kind: currentHotkeyKind, error: currentHotkeyError }}
            onNotice={showHotkeyNotice}
            others={hotkeyTargets}
            setSnapshot={setAppSnapshot}
          />
        </span>
        <div className="window-pinner-limit"><span>最大数量</span><CountPicker ariaLabel="最大置顶数量" limits={WINDOW_PIN_LIMITS} onChange={(value) => void saveMaxPins(value)} value={snapshot?.maxPins ?? 10} /></div>
        <button className="secondary-action danger" disabled={!snapshot?.windows.length} onClick={() => void unpinAll()} type="button"><Pin size={13} />全部取消</button>
      </div>
      <div className="window-pinner-list">
        <div className="window-pinner-list-header"><span>已置顶窗口</span><span>{snapshot?.windows.length ?? 0} 项</span></div>
        <div className="window-pinner-list-body">
          {snapshot?.windows.length ? snapshot.windows.map((item) => (
            <article key={item.hwnd}><span className="window-pinner-item-icon"><Pin size={15} /></span><span title={item.title}>{item.title}</span><button title="取消置顶" onClick={() => void unpin(item.hwnd)} type="button"><X size={14} /></button></article>
          )) : <div className="window-pinner-empty"><Pin size={30} /><strong>暂无置顶窗口</strong><span>切换到目标窗口后按 {currentHotkey ? formatHotkeyForDisplay(currentHotkey) : "已配置快捷键"}</span></div>}
        </div>
      </div>
      {hotkeyNotice ? <HotkeyNoticeDialog closing={hotkeyNoticeClosing} notice={hotkeyNotice} onClose={closeHotkeyNotice} /> : null}
    </section>
  );
}

function TimerDurationPicker({
  value,
  onChange,
}: {
  value: TimerDurationParts;
  onChange: (patch: Partial<TimerDurationParts>) => void;
}) {
  const inputBufferRef = useRef<Partial<Record<TimerDurationField, string>>>({});
  const valueRef = useRef(value);
  const stepQueueRef = useRef<Array<{ field: TimerDurationField; delta: number }>>([]);
  const stepFrameRef = useRef<number | null>(null);
  const holdTimeoutRef = useRef<number | null>(null);
  const holdActiveRef = useRef(false);
  const holdStartedRef = useRef(false);
  const holdStepCountRef = useRef(0);
  const fields: Array<{ key: TimerDurationField; label: string }> = [
    { key: "hours", label: "小时" },
    { key: "minutes", label: "分钟" },
    { key: "seconds", label: "秒" },
  ];

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => () => {
    if (stepFrameRef.current !== null) {
      window.cancelAnimationFrame(stepFrameRef.current);
    }
    if (holdTimeoutRef.current !== null) {
      window.clearTimeout(holdTimeoutRef.current);
    }
  }, []);

  function fieldValue(field: TimerDurationField) {
    return clampDurationPart(value[field], durationFieldMax(field));
  }

  function fieldValueFromRef(field: TimerDurationField) {
    return clampDurationPart(valueRef.current[field], durationFieldMax(field));
  }

  function updateField(field: TimerDurationField, nextValue: number) {
    const next = String(wrapDurationPart(nextValue, durationFieldMax(field)));
    valueRef.current = { ...valueRef.current, [field]: next };
    onChange({ [field]: next });
  }

  function stepFieldNow(field: TimerDurationField, delta: number) {
    inputBufferRef.current[field] = "";
    updateField(field, fieldValueFromRef(field) + delta);
  }

  function flushQueuedStep() {
    const nextStep = stepQueueRef.current.shift();
    if (nextStep) {
      stepFieldNow(nextStep.field, nextStep.delta);
    }
    if (stepQueueRef.current.length > 0) {
      stepFrameRef.current = window.requestAnimationFrame(flushQueuedStep);
    } else {
      stepFrameRef.current = null;
    }
  }

  function queueStepField(field: TimerDurationField, delta: number) {
    stepQueueRef.current.push({ field, delta });
    if (stepFrameRef.current === null) {
      stepFrameRef.current = window.requestAnimationFrame(flushQueuedStep);
    }
  }

  function stopHoldStep() {
    holdActiveRef.current = false;
    if (holdTimeoutRef.current !== null) {
      window.clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
  }

  function scheduleHoldStep(field: TimerDurationField, delta: number) {
    if (!holdActiveRef.current) {
      return;
    }
    holdStartedRef.current = true;
    queueStepField(field, delta);
    holdStepCountRef.current += 1;
    const nextDelay = Math.max(34, 190 - holdStepCountRef.current * 12);
    holdTimeoutRef.current = window.setTimeout(() => scheduleHoldStep(field, delta), nextDelay);
  }

  function startHoldStep(field: TimerDurationField, delta: number) {
    stopHoldStep();
    holdActiveRef.current = true;
    holdStartedRef.current = false;
    holdStepCountRef.current = 0;
    holdTimeoutRef.current = window.setTimeout(() => scheduleHoldStep(field, delta), 260);
  }

  function handleStepButtonPointerDown(event: ReactPointerEvent<HTMLButtonElement>, field: TimerDurationField, delta: number) {
    event.currentTarget.setPointerCapture(event.pointerId);
    startHoldStep(field, delta);
  }

  function handleStepButtonPointerUp(event: ReactPointerEvent<HTMLButtonElement>, field: TimerDurationField, delta: number) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const wasHolding = holdStartedRef.current;
    stopHoldStep();
    if (!wasHolding) {
      queueStepField(field, delta);
    }
  }

  function handleWheel(event: ReactWheelEvent<HTMLButtonElement>, field: TimerDurationField) {
    event.preventDefault();
    stepFieldNow(field, event.deltaY < 0 ? 1 : -1);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, field: TimerDurationField) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      stepFieldNow(field, 1);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      stepFieldNow(field, -1);
      return;
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      inputBufferRef.current[field] = "";
      updateField(field, 0);
      return;
    }
    if (!/^\d$/.test(event.key)) {
      return;
    }
    event.preventDefault();
    const max = durationFieldMax(field);
    const currentBuffer = inputBufferRef.current[field] ?? "";
    if (!currentBuffer) {
      inputBufferRef.current[field] = event.key;
      updateField(field, Number(event.key));
      return;
    }
    const candidate = Number(`${currentBuffer}${event.key}`);
    if (candidate <= max) {
      inputBufferRef.current[field] = "";
      updateField(field, candidate);
    } else if (event.key === "0") {
      inputBufferRef.current[field] = "";
      updateField(field, 0);
    }
  }

  function resetBuffer(field: TimerDurationField) {
    inputBufferRef.current[field] = "";
  }

  return (
    <div className="timer-duration-picker" aria-label="倒计时时长">
      <div className="timer-duration-picker-controls top">
        {fields.map((field) => (
          <button
            className={field.key}
            key={field.key}
            onBlur={stopHoldStep}
            onPointerCancel={stopHoldStep}
            onPointerDown={(event) => handleStepButtonPointerDown(event, field.key, 1)}
            onPointerLeave={stopHoldStep}
            onPointerUp={(event) => handleStepButtonPointerUp(event, field.key, 1)}
            tabIndex={-1}
            type="button"
          >
            <ChevronUp size={18} />
          </button>
        ))}
      </div>
      <div className="timer-duration-display">
        {fields.map((field, index) => (
          <div className="timer-duration-segment-wrap" key={field.key}>
            <button
              aria-label={`${field.label}，当前 ${pad2(fieldValue(field.key))}`}
              className="timer-duration-segment"
              onBlur={() => resetBuffer(field.key)}
              onFocus={() => resetBuffer(field.key)}
              onKeyDown={(event) => handleKeyDown(event, field.key)}
              onWheel={(event) => handleWheel(event, field.key)}
              type="button"
            >
              {pad2(fieldValue(field.key))}
            </button>
            {index < fields.length - 1 ? <span className="timer-duration-separator">:</span> : null}
          </div>
        ))}
      </div>
      <div className="timer-duration-picker-controls bottom">
        {fields.map((field) => (
          <button
            className={field.key}
            key={field.key}
            onBlur={stopHoldStep}
            onPointerCancel={stopHoldStep}
            onPointerDown={(event) => handleStepButtonPointerDown(event, field.key, -1)}
            onPointerLeave={stopHoldStep}
            onPointerUp={(event) => handleStepButtonPointerUp(event, field.key, -1)}
            tabIndex={-1}
            type="button"
          >
            <ChevronDown size={18} />
          </button>
        ))}
      </div>
    </div>
  );
}

function TimerToolPage({ tool }: { tool: Tool }) {
  const [snapshot, setSnapshot] = useState<TimerSnapshot | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createClosing, setCreateClosing] = useState(false);
  const [editTarget, setEditTarget] = useState<TimerEntry | null>(null);
  const [editClosing, setEditClosing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TimerEntry | null>(null);
  const [deleteClosing, setDeleteClosing] = useState(false);
  const [orderedTimerIds, setOrderedTimerIds] = useState<string[]>([]);
  const [timerDragging, setTimerDragging] = useState(false);
  const [draggingTimerId, setDraggingTimerId] = useState<string | null>(null);
  const [timerDragSettling, setTimerDragSettling] = useState(false);
  const [openFreeWindowLabels, setOpenFreeWindowLabels] = useState<Set<string>>(() => new Set());
  const [createKind, setCreateKind] = useState<TimerKind>("stopwatch");
  const [createDraft, setCreateDraft] = useState<TimerCreateDraft>({
    name: "",
    hours: "0",
    minutes: "25",
    seconds: "0",
    notificationsEnabled: true,
  });
  const [now, setNow] = useState(() => new Date());
  const { pushToast, toast: currentToast } = useToastQueue();
  const dragClickSuppressedRef = useRef(false);
  const orderedTimerIdsRef = useRef<string[]>([]);
  const manualTimerIdsRef = useRef<string[]>([]);
  const timerOrderSavingRef = useRef(false);
  const timerDragSettlingRef = useRef<number | null>(null);
  const timerSnapshotQuietUntilRef = useRef(0);
  const timerListRef = useRef<HTMLElement | null>(null);

  const loadSnapshot = useCallback(async () => {
    if (timerOrderSavingRef.current || Date.now() < timerSnapshotQuietUntilRef.current) {
      return;
    }
    setSnapshot(await invoke<TimerSnapshot>("timer_get_snapshot"));
  }, []);

  const loadDetachedCount = useCallback(async () => {
    try {
      const labels = await getOpenFreeWindowLabels();
      setOpenFreeWindowLabels(new Set(labels));
    } catch {
      setOpenFreeWindowLabels(new Set());
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
    void loadDetachedCount();
    const tick = window.setInterval(() => {
      void loadSnapshot();
      void loadDetachedCount();
    }, 1000);
    return () => window.clearInterval(tick);
  }, [loadSnapshot, loadDetachedCount]);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  const timers = snapshot?.timers ?? [];
  const manualTimerIds = useMemo(
    () => [...timers].sort((first, second) => first.order - second.order).map((timer) => timer.id),
    [timers],
  );
  const timerById = useMemo(() => new Map(timers.map((timer) => [timer.id, timer])), [timers]);
  const displayTimerIds = useMemo(
    () => [
      ...manualTimerIds.filter((id) => timerById.get(id)?.status === "running"),
      ...manualTimerIds.filter((id) => timerById.get(id)?.status !== "running"),
    ],
    [manualTimerIds, timerById],
  );
  const orderedTimers = orderedTimerIds
    .map((id) => timerById.get(id))
    .filter((timer): timer is TimerEntry => Boolean(timer));

  useEffect(() => {
    if (timerDragging || timerOrderSavingRef.current) {
      return;
    }
    manualTimerIdsRef.current = manualTimerIds;
    orderedTimerIdsRef.current = displayTimerIds;
    setOrderedTimerIds((current) => (sameTimerOrder(current, displayTimerIds) ? current : displayTimerIds));
  }, [timerDragging, manualTimerIds, displayTimerIds]);

  useEffect(() => () => {
    if (timerDragSettlingRef.current !== null) {
      window.clearTimeout(timerDragSettlingRef.current);
    }
  }, []);

  async function createTimer() {
    const seconds = createKind === "countdown" ? parseDurationParts(createDraft) : null;
    if (createKind === "countdown" && !seconds) {
      pushToast("请输入有效倒计时时长");
      return;
    }
    const nextSnapshot = await invoke<TimerSnapshot>("timer_create", {
      input: {
        kind: createKind,
        name: createDraft.name,
        note: "",
        durationSeconds: seconds,
        notificationsEnabled: createKind === "countdown" ? createDraft.notificationsEnabled : false,
      },
    });
    setSnapshot(nextSnapshot);
    setCreateOpen(false);
    setCreateDraft({
      name: "",
      hours: "0",
      minutes: "25",
      seconds: "0",
      notificationsEnabled: true,
    });
    pushToast("计时器已创建");
  }

  async function runCommand(command: string, id: string, message: string) {
    const nextSnapshot = await invoke<TimerSnapshot>(command, { id });
    setSnapshot(nextSnapshot);
    pushToast(message);
  }

  async function toggleNotification(timer: TimerEntry) {
    if (timer.kind !== "countdown") {
      return;
    }
    const nextSnapshot = await invoke<TimerSnapshot>("timer_update", {
      input: {
        id: timer.id,
        notificationsEnabled: !timer.notificationsEnabled,
      },
    });
    setSnapshot(nextSnapshot);
    pushToast(!timer.notificationsEnabled ? "结束提醒已开启" : "结束提醒已关闭");
  }

  function updateCreateDraft(patch: Partial<TimerCreateDraft>) {
    setCreateDraft((current) => ({ ...current, ...patch }));
  }

  function updateDurationDraft(patch: Partial<TimerDurationParts>): void;
  function updateDurationDraft(field: TimerDurationField, value: string): void;
  function updateDurationDraft(patchOrField: Partial<TimerDurationParts> | TimerDurationField, value?: string) {
    if (typeof patchOrField === "string") {
      setCreateDraft((current) => ({ ...current, [patchOrField]: (value ?? "").replace(/\D/g, "") }));
      return;
    }
    setCreateDraft((current) => ({ ...current, ...patchOrField }));
  }

  function normalizeDurationDraftField(field: TimerDurationField) {
    setCreateDraft((current) => ({ ...current, [field]: String(clampDurationPart(current[field], durationFieldMax(field))) }));
  }

  function changeDurationDraftByWheel(event: ReactWheelEvent<HTMLInputElement>, field: TimerDurationField) {
    event.preventDefault();
    setCreateDraft((current) => {
      const step = event.deltaY < 0 ? 1 : -1;
      return { ...current, [field]: String(wrapDurationPart(clampDurationPart(current[field], durationFieldMax(field)) + step, durationFieldMax(field))) };
    });
  }

  function closeCreateDialog() {
    setCreateClosing(true);
    window.setTimeout(() => {
      setCreateOpen(false);
      setCreateClosing(false);
    }, 180);
  }

  function openCreateDialog() {
    setCreateKind("stopwatch");
    setCreateDraft({
      name: "",
      hours: "0",
      minutes: "25",
      seconds: "0",
      notificationsEnabled: true,
    });
    setCreateOpen(true);
  }

  function openEditDialog(timer: TimerEntry) {
    if (timer.status === "running") {
      pushToast("计时器运行中，暂停后可编辑");
      return;
    }
    setEditTarget(timer);
    setCreateKind(timer.kind);
    setCreateDraft({
      name: timer.name,
      ...secondsToTimerDraftParts(timer.durationMs ? Math.ceil(timer.durationMs / 1000) : 25 * 60),
      notificationsEnabled: timer.notificationsEnabled,
    });
  }

  function closeEditDialog() {
    setEditClosing(true);
    window.setTimeout(() => {
      setEditTarget(null);
      setEditClosing(false);
    }, 180);
  }

  function closeDeleteDialog() {
    setDeleteClosing(true);
    window.setTimeout(() => {
      setDeleteTarget(null);
      setDeleteClosing(false);
    }, 180);
  }

  async function saveEditTimer() {
    if (!editTarget) {
      return;
    }
    const seconds = editTarget.kind === "countdown" ? parseDurationParts(createDraft) : null;
    if (editTarget.kind === "countdown" && !seconds) {
      pushToast("请输入有效倒计时时长");
      return;
    }
    const nextSnapshot = await invoke<TimerSnapshot>("timer_update", {
      input: {
        id: editTarget.id,
        name: createDraft.name,
        note: "",
        durationSeconds: seconds,
        notificationsEnabled: editTarget.kind === "countdown" ? createDraft.notificationsEnabled : false,
      },
    });
    setSnapshot(nextSnapshot);
    closeEditDialog();
    pushToast("计时器已保存");
  }

  async function confirmDeleteTimer() {
    if (!deleteTarget) {
      return;
    }
    await runCommand("timer_delete", deleteTarget.id, "计时器已删除");
    closeDeleteDialog();
  }

  async function pauseRunningTimers() {
    const nextSnapshot = await invoke<TimerSnapshot>("timer_pause_running");
    setSnapshot(nextSnapshot);
    pushToast("运行中的计时器已暂停");
  }

  async function resetActiveTimers() {
    const nextSnapshot = await invoke<TimerSnapshot>("timer_reset_active");
    setSnapshot(nextSnapshot);
    pushToast("计时器已重置");
  }

  async function openTimerFreeWindow(timer: TimerEntry) {
    const label = timerFreeWindowLabel(timer.id);
    try {
      if (openFreeWindowLabels.has(label)) {
        await closeFreeWindow(label);
        await loadDetachedCount();
        pushToast("自由窗口已关闭");
        return;
      }
      await openFreeWindow(label, `free.html?kind=timer&id=${encodeURIComponent(timer.id)}`, timer.name);
      await loadDetachedCount();
      pushToast("自由窗口已打开");
    } catch (error) {
      pushToast(`打开自由窗口失败：${String(error)}`);
    }
  }

  async function openClockFreeWindow() {
    const label = "tool-timer-clock";
    try {
      if (openFreeWindowLabels.has(label)) {
        await closeFreeWindow(label);
        await loadDetachedCount();
        pushToast("本地时间窗口已关闭");
        return;
      }
      await openFreeWindow(label, "free.html?kind=clock", "本地时间");
      await loadDetachedCount();
      pushToast("本地时间窗口已打开");
    } catch (error) {
      pushToast(`打开本地时间窗口失败：${String(error)}`);
    }
  }

  async function persistTimerOrder(ids: string[]) {
    try {
      await invoke<TimerSnapshot>("timer_reorder", {
        input: { ids },
      });
      pushToast("计时器排序已保存");
    } catch {
      pushToast("计时器排序保存失败");
    } finally {
      timerOrderSavingRef.current = false;
      timerSnapshotQuietUntilRef.current = Math.max(timerSnapshotQuietUntilRef.current, Date.now() + 450);
    }
  }

  function toManualTimerOrder(displayIds: string[]) {
    const runningIds = new Set(timers.filter((timer) => timer.status === "running").map((timer) => timer.id));
    const nextRestIds = displayIds.filter((id) => !runningIds.has(id));
    const restQueue = [...nextRestIds];
    return manualTimerIdsRef.current.map((id) => (runningIds.has(id) ? id : restQueue.shift() ?? id));
  }

  function handleTimerReorder(ids: string[]) {
    orderedTimerIdsRef.current = ids;
    setOrderedTimerIds((current) => (sameTimerOrder(current, ids) ? current : ids));
  }

  function handleTimerDragStart(id: string) {
    if (timerDragSettlingRef.current !== null) {
      window.clearTimeout(timerDragSettlingRef.current);
      timerDragSettlingRef.current = null;
    }
    dragClickSuppressedRef.current = true;
    setDraggingTimerId(id);
    setTimerDragging(true);
    setTimerDragSettling(true);
  }

  function handleTimerDragEnd() {
    timerSnapshotQuietUntilRef.current = Date.now() + 700;
    timerOrderSavingRef.current = true;
    const ids = toManualTimerOrder(orderedTimerIdsRef.current);
    const nextDisplayIds = [
      ...ids.filter((id) => timerById.get(id)?.status === "running"),
      ...ids.filter((id) => timerById.get(id)?.status !== "running"),
    ];
    manualTimerIdsRef.current = ids;
    orderedTimerIdsRef.current = nextDisplayIds;
    setOrderedTimerIds((current) => (sameTimerOrder(current, nextDisplayIds) ? current : nextDisplayIds));
    setTimerDragging(false);
    setDraggingTimerId(null);
    window.requestAnimationFrame(() => {
      void persistTimerOrder(ids);
    });
    timerDragSettlingRef.current = window.setTimeout(() => {
      setTimerDragSettling(false);
      timerDragSettlingRef.current = null;
    }, 80);
    window.setTimeout(() => {
      dragClickSuppressedRef.current = false;
    }, 80);
  }

  const runningCount = timers.filter((timer) => timer.status === "running").length;
  const pausedCount = timers.filter((timer) => timer.status === "paused" && timer.elapsedMs > 0).length;
  const finishedCount = timers.filter((timer) => timer.kind === "countdown" && timer.status === "finished").length;
  const resettableCount = timers.filter((timer) => timer.status === "running" || timer.status === "finished" || timer.elapsedMs > 0).length;

  return (
    <section className="tool-page timer-page">
      <header className="timer-header">
        <div>
          <div className="timer-heading">
            <Clock size={22} />
            <h1>{tool.name}</h1>
            <div className="timer-header-stats" aria-label="计时器统计">
              <span className="total">总数 <strong>{timers.length}/20</strong></span>
              <i aria-hidden="true" />
              <span className="running">运行 <strong>{runningCount}</strong></span>
              <i aria-hidden="true" />
              <span className="paused">暂停 <strong>{pausedCount}</strong></span>
              <i aria-hidden="true" />
              <span className="finished">结束 <strong>{finishedCount}</strong></span>
              <i aria-hidden="true" />
              <span className="window">窗口 <strong>{openFreeWindowLabels.size}</strong></span>
            </div>
          </div>
        </div>
        <div className="timer-header-actions">
          <button aria-label="暂停全部" className={`secondary-action timer-bulk-button ${runningCount > 0 ? "visible" : "hidden"}`} disabled={runningCount === 0} onClick={() => void pauseRunningTimers()} title="暂停全部" type="button">
            <Pause size={18} />
          </button>
          <button aria-label="重置全部" className={`secondary-action timer-bulk-button ${resettableCount > 0 ? "visible" : "hidden"}`} disabled={resettableCount === 0} onClick={() => void resetActiveTimers()} title="重置全部" type="button">
            <RotateCcw size={18} />
          </button>
          <button aria-label="添加计时器" className="primary-action timer-add-button" disabled={timers.length >= 20} onClick={openCreateDialog} title="添加计时器" type="button">
            <Plus size={20} />
          </button>
        </div>
      </header>

      <div className="timer-scroll-area">
        <section
          className={`timer-local-card ${openFreeWindowLabels.has("tool-timer-clock") ? "free-open" : ""}`}
          aria-label="本地时间"
          onClick={() => void openClockFreeWindow()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              void openClockFreeWindow();
            }
          }}
          role="button"
          tabIndex={0}
          title="点击打开本地时间自由窗口"
        >
          <div>
            <span>本地时间</span>
            <small>{formatTimerDate(now)}</small>
          </div>
          <strong>{formatLocalTime(now)}</strong>
        </section>

        {orderedTimers.length === 0 ? (
          <p className="timer-empty">暂无计时器，先创建一个倒计时或正计时。</p>
        ) : (
        <Reorder.Group
          as="section"
          axis="y"
          className={`timer-list ${timerDragging || timerDragSettling ? "reordering" : ""}`}
          layout="position"
          onReorder={handleTimerReorder}
          ref={timerListRef}
          values={orderedTimerIds}
          aria-label="计时器列表"
        >
          {orderedTimers.map((timer) => {
            const isRunning = timer.status === "running";
            const isFinished = timer.status === "finished";
            const canReset = !isRunning && (timer.elapsedMs > 0 || isFinished);
            const stateClassName = timerStateClassName(timer);
            const freeWindowOpen = openFreeWindowLabels.has(timerFreeWindowLabel(timer.id));
            return (
              <TimerReorderCard
                className={`timer-card ${stateClassName} ${draggingTimerId === timer.id ? "dragging" : ""}`}
                dragConstraints={timerListRef}
                isDragging={draggingTimerId === timer.id}
                key={timer.id}
                onCardClick={() => {
                  if (dragClickSuppressedRef.current) {
                    return;
                  }
                  openEditDialog(timer);
                }}
                onDragEnd={handleTimerDragEnd}
                onDragStart={handleTimerDragStart}
                timer={timer}
                title={timer.name}
              >
                {(startDrag) => (
                <>
                <div className="timer-card-top">
                  <span
                    aria-label="拖动排序"
                    className="timer-drag-handle"
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={startDrag}
                    role="button"
                    title="拖动排序"
                  >
                    <GripVertical size={18} />
                  </span>
                  <h2 title={timer.name}>{timer.name}</h2>
                  <span className={`timer-kind-badge ${timer.kind}`}>{timer.kind === "countdown" ? "倒计时" : "正计时"}</span>
                  <span className={`timer-status-badge ${stateClassName}`}>{timerStatusLabel(timer)}</span>
                </div>
                <div className="timer-card-bottom">
                  <strong className="timer-main-readout">{formatTimerReadout(timer)}</strong>
                  <span className="timer-original-duration">
                    {timer.kind === "countdown" && timer.durationMs ? `原始 ${formatTimerDuration(timer.durationMs)}` : ""}
                  </span>
                  <div className="timer-actions">
                    {isRunning ? (
                      <button className="timer-action-button primary" title="暂停" onClick={(event) => { event.stopPropagation(); void runCommand("timer_pause", timer.id, "计时器已暂停"); }} type="button"><Pause size={21} /></button>
                    ) : !isFinished ? (
                      <button className="timer-action-button primary" title="开始" onClick={(event) => { event.stopPropagation(); void runCommand("timer_start", timer.id, "计时器已开始"); }} type="button"><Play size={22} /></button>
                    ) : null}
                    {canReset ? (
                      <button className="timer-action-button" title="重置" onClick={(event) => { event.stopPropagation(); void runCommand("timer_reset", timer.id, "计时器已重置"); }} type="button"><RotateCcw size={19} /></button>
                    ) : null}
                    {timer.kind === "countdown" ? (
                      <button
                        aria-label={timer.notificationsEnabled ? "关闭结束提醒" : "开启结束提醒"}
                        className={timer.notificationsEnabled ? "timer-action-button timer-bell-button active" : "timer-action-button timer-bell-button inactive"}
                        onClick={(event) => {
                          event.stopPropagation();
                          void toggleNotification(timer);
                        }}
                        title={timer.notificationsEnabled ? "结束提醒已开启" : "结束提醒已关闭"}
                        type="button"
                      >
                        {timer.notificationsEnabled ? <Bell size={18} /> : <BellOff size={18} />}
                      </button>
                    ) : null}
                    <button className={`timer-action-button ${freeWindowOpen ? "active" : ""}`} title={freeWindowOpen ? "关闭自由窗口" : "自由窗口"} onClick={(event) => { event.stopPropagation(); void openTimerFreeWindow(timer); }} type="button"><Maximize2 size={20} /></button>
                    {!isRunning ? (
                      <button className="timer-action-button danger" title="删除" onClick={(event) => { event.stopPropagation(); setDeleteTarget(timer); }} type="button"><Trash2 size={20} /></button>
                    ) : null}
                  </div>
                </div>
                </>
                )}
              </TimerReorderCard>
            );
          })}
        </Reorder.Group>
        )}

      </div>

      {createOpen ? createPortal(
        <div className={`dialog-backdrop ${createClosing ? "closing" : ""}`} onMouseDown={closeCreateDialog} role="presentation">
          <section aria-modal="true" className={`update-dialog timer-create-dialog ${createClosing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
            <header className="update-dialog-header">
              <div>
                <h2>添加计时器</h2>
                <p>名称允许重复，软件内部会使用唯一 ID 管理。</p>
              </div>
              <SegmentedControl
                ariaLabel="计时类型"
                className="timer-create-kind"
                onChange={setCreateKind}
                options={[{ value: "stopwatch" as TimerKind, label: "正" }, { value: "countdown" as TimerKind, label: "倒" }]}
                value={createKind}
              />
              <button aria-label="关闭" className="dialog-close-button" onClick={closeCreateDialog} type="button"><X size={18} /></button>
            </header>
            <div className="timer-create-dialog-body">
              <label>
                <span>名称</span>
                <input autoFocus onChange={(event) => updateCreateDraft({ name: event.target.value })} placeholder="例如 工作、煮面、休息" value={createDraft.name} />
              </label>
              <AnimatePresence initial={false}>
                {createKind === "countdown" ? (
                  <motion.div
                    animate={{ height: "auto", marginTop: 10, opacity: 1 }}
                    className="timer-countdown-fields"
                    exit={{ height: 0, marginTop: 0, opacity: 0 }}
                    initial={{ height: 0, marginTop: 0, opacity: 0 }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  >
                    <TimerDurationPicker value={createDraft} onChange={updateDurationDraft} />
                    <div className="timer-duration-grid legacy">
                      <label>
                        <span>小时</span>
                        <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("hours")} onChange={(event) => updateDurationDraft("hours", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "hours")} value={createDraft.hours} />
                      </label>
                      <label>
                        <span>分钟</span>
                        <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("minutes")} onChange={(event) => updateDurationDraft("minutes", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "minutes")} value={createDraft.minutes} />
                      </label>
                      <label>
                        <span>秒</span>
                        <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("seconds")} onChange={(event) => updateDurationDraft("seconds", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "seconds")} value={createDraft.seconds} />
                      </label>
                    </div>
                    <label className="timer-create-checkbox">
                      <span>结束时发送系统通知</span>
                      <input checked={createDraft.notificationsEnabled} onChange={(event) => updateCreateDraft({ notificationsEnabled: event.currentTarget.checked })} type="checkbox" />
                    </label>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
            <footer className="update-dialog-actions">
              <button className="secondary-action" onClick={closeCreateDialog} type="button">取消</button>
              <button className="primary-action" onClick={() => void createTimer()} type="button">保存</button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
      {editTarget ? createPortal(
        <div className={`dialog-backdrop ${editClosing ? "closing" : ""}`} onMouseDown={closeEditDialog} role="presentation">
          <section aria-modal="true" className={`update-dialog timer-create-dialog ${editClosing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
            <header className="update-dialog-header">
              <div>
                <h2>编辑计时器</h2>
                <p>修改名称、通知与倒计时时长。</p>
              </div>
              <button aria-label="关闭" className="dialog-close-button" onClick={closeEditDialog} type="button"><X size={18} /></button>
            </header>
            <div className="timer-create-dialog-body">
              <label>
                <span>名称</span>
                <input autoFocus onChange={(event) => updateCreateDraft({ name: event.target.value })} placeholder="例如 工作、煮面、休息" value={createDraft.name} />
              </label>
              {editTarget.kind === "countdown" ? (
                <div className="timer-countdown-fields static">
                  <TimerDurationPicker value={createDraft} onChange={updateDurationDraft} />
                  <div className="timer-duration-grid legacy">
                    <label>
                      <span>小时</span>
                      <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("hours")} onChange={(event) => updateDurationDraft("hours", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "hours")} value={createDraft.hours} />
                    </label>
                    <label>
                      <span>分钟</span>
                      <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("minutes")} onChange={(event) => updateDurationDraft("minutes", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "minutes")} value={createDraft.minutes} />
                    </label>
                    <label>
                      <span>秒</span>
                      <input inputMode="numeric" onBlur={() => normalizeDurationDraftField("seconds")} onChange={(event) => updateDurationDraft("seconds", event.target.value)} onWheel={(event) => changeDurationDraftByWheel(event, "seconds")} value={createDraft.seconds} />
                    </label>
                  </div>
                  <label className="timer-create-checkbox">
                    <span>结束时发送系统通知</span>
                    <input checked={createDraft.notificationsEnabled} onChange={(event) => updateCreateDraft({ notificationsEnabled: event.currentTarget.checked })} type="checkbox" />
                  </label>
                </div>
              ) : null}
            </div>
            <footer className="update-dialog-actions">
              <button className="secondary-action" onClick={closeEditDialog} type="button">取消</button>
              <button className="primary-action" onClick={() => void saveEditTimer()} type="button">保存</button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
      {deleteTarget ? createPortal(
        <div className={`dialog-backdrop ${deleteClosing ? "closing" : ""}`} onMouseDown={closeDeleteDialog} role="presentation">
          <section aria-modal="true" className={`update-dialog timer-delete-dialog ${deleteClosing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
            <header className="update-dialog-header">
              <div className="update-dialog-icon danger"><Trash2 size={17} /></div>
              <div>
                <h2>删除计时器</h2>
                <p className="dialog-danger-text">确定删除“{deleteTarget.name}”吗？此操作无法撤销。</p>
              </div>
              <button aria-label="关闭" className="dialog-close-button" onClick={closeDeleteDialog} type="button"><X size={16} /></button>
            </header>
            <footer className="update-dialog-actions">
              <button className="secondary-action" onClick={closeDeleteDialog} type="button">取消</button>
              <button className="primary-action" onClick={() => void confirmDeleteTimer()} type="button">确认删除</button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
      {currentToast ? createPortal(<div className="app-toast" key={currentToast.id}>{currentToast.text}</div>, document.body) : null}
    </section>
  );
}

function parseDurationParts(draft: TimerCreateDraft) {
  const parts = [draft.hours, draft.minutes, draft.seconds].map((part) => Number.parseInt(part, 10));
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) {
    return null;
  }
  const [hours, minutes, seconds] = parts;
  if (minutes > 59 || seconds > 59) {
    return null;
  }
  const total = hours * 3600 + minutes * 60 + seconds;
  if (total <= 0 || total > 99 * 3600 + 59 * 60 + 59) {
    return null;
  }
  return total;
}

function secondsToTimerDraftParts(totalSeconds: number) {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.min(99, Math.floor(safeSeconds / 3600));
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return {
    hours: String(hours),
    minutes: String(minutes),
    seconds: String(seconds),
  };
}

function durationFieldMax(field: TimerDurationField) {
  return field === "hours" ? 99 : 59;
}

function clampDurationPart(value: string | number, max: number) {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.min(Math.max(parsed, 0), max);
}

function wrapDurationPart(value: number, max: number) {
  if (value < 0) {
    return max;
  }
  if (value > max) {
    return 0;
  }
  return value;
}

function formatTimerReadout(timer: TimerEntry) {
  const ms = timer.kind === "countdown" ? timer.remainingMs ?? 0 : timer.elapsedMs;
  return formatTimerDuration(ms);
}

function formatTimerDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

function timerStatusLabel(timer: TimerEntry) {
  if (timer.status === "paused") {
    return timer.elapsedMs > 0 ? "已暂停" : "未开始";
  }
  return ({
    running: "进行中",
    finished: "已结束",
  } as Record<Exclude<TimerStatus, "paused">, string>)[timer.status];
}

function timerStateClassName(timer: TimerEntry) {
  if (timer.status === "paused") {
    return timer.elapsedMs > 0 ? "paused" : "not-started";
  }
  return timer.status;
}

function formatTimerDate(value: Date) {
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return `${pad2(value.getMonth() + 1)}/${pad2(value.getDate())}${weekdays[value.getDay()]}`;
}

function formatLocalTime(value: Date) {
  return `${pad2(value.getHours())}:${pad2(value.getMinutes())}:${pad2(value.getSeconds())}`;
}

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function KeyUsageToolPage({ tool }: { tool: Tool }) {
  const [snapshot, setSnapshot] = useState<KeyUsageSnapshot | null>(null);
  const [range, setRange] = useState<AppUsageRange>("day");
  const [clearOpen, setClearOpen] = useState(false);
  const [clearClosing, setClearClosing] = useState(false);
  const [trendTarget, setTrendTarget] = useState("__total");
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [rankingScrolled, setRankingScrolled] = useState(false);
  const pageRef = useRef<HTMLElement | null>(null);
  const rankingRef = useRef<HTMLDivElement | null>(null);
  const { pushToast, toast: currentToast } = useToastQueue();

  useEffect(() => {
    let active = true;
    async function refresh() {
      const nextSnapshot = await invoke<KeyUsageSnapshot>("key_usage_get_snapshot");
      if (active) {
        setSnapshot(nextSnapshot);
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const ranges: AppUsageRange[] = ["day", "week", "month", "year"];
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isTextInputTarget(event.target) || isHotkeyRecordingTarget(event.target)) {
        return;
      }
      const element = event.target instanceof HTMLElement ? event.target : null;
      if (element?.closest('[role="dialog"]')) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      const currentIndex = ranges.indexOf(range);
      const nextIndex = event.key === "ArrowLeft"
        ? (currentIndex - 1 + ranges.length) % ranges.length
        : (currentIndex + 1) % ranges.length;
      event.preventDefault();
      setRange(ranges[nextIndex]);
      pushToast(`${event.key === "ArrowLeft" ? "←" : "→"} ${formatAppUsageRangeSubtitle(ranges[nextIndex])}`);
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [pushToast, range]);

  const rangeData = useMemo(() => buildKeyUsageRangeData(snapshot, range, trendTarget), [range, snapshot, trendTarget]);
  const selectedKey = trendTarget === "__total" ? null : trendTarget;

  useEffect(() => {
    if (selectedKey && !rangeData.keyCounts[selectedKey]) {
      setTrendTarget("__total");
    }
  }, [rangeData.keyCounts, selectedKey]);

  function selectKey(key: string, scrollToChart = false) {
    setTrendTarget((current) => current === key ? "__total" : key);
    if (scrollToChart) {
      pageRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function closeClearDialog() {
    setClearClosing(true);
    window.setTimeout(() => {
      setClearOpen(false);
      setClearClosing(false);
    }, 170);
  }

  async function clearUsage() {
    setSnapshot(await invoke<KeyUsageSnapshot>("key_usage_clear"));
    closeClearDialog();
    pushToast("按键统计已清空");
  }

  return (
    <section className="tool-page app-usage-page key-usage-page" ref={pageRef}>
      <header className="app-usage-header">
        <div className="app-usage-heading">
          <Keyboard size={22} />
          <h1>{tool.name}</h1>
        </div>
        <SegmentedControl
          ariaLabel="统计范围"
          className="app-usage-range"
          onChange={setRange}
          options={["day", "week", "month", "year"].map((value, index) => ({ value: value as AppUsageRange, label: ["日", "周", "月", "年"][index] }))}
          value={range}
        />
      </header>

      <div className="app-usage-summary key-usage-summary">
        <article>
          <div><Gauge size={14} />总计按下</div>
          <strong>{formatKeyCount(rangeData.totalCount)}<small>次</small></strong>
        </article>
        <article>
          <div><Keyboard size={14} />键盘按下</div>
          <strong>{formatKeyCount(rangeData.keyboardCount)}<small>次</small></strong>
        </article>
        <article>
          <div><MousePointer2 size={14} />鼠标按下</div>
          <strong>{formatKeyCount(rangeData.mouseCount)}<small>次</small></strong>
        </article>
        <article>
          <div><Keyboard size={14} />使用按键数</div>
          <strong>{rangeData.uniqueKeyCount}<small>个</small></strong>
        </article>
      </div>

      <div className="app-usage-main-grid key-usage-main-grid">
        <section className="app-usage-panel app-usage-chart-panel">
          <div className="app-usage-panel-title key-usage-panel-title">
            <h2>按键趋势</h2>
            <div className="app-usage-trend-reset-slot">
              {selectedKey ? (
                <button className="app-usage-trend-reset" title="切换到总次数" aria-label="切换到总次数" onClick={() => setTrendTarget("__total")} type="button">
                  <RotateCcw size={12} />
                </button>
              ) : null}
            </div>
            <div className="app-usage-trend-controls">
              <strong>{selectedKey ? keyUsageDisplayName(selectedKey) : "总次数"}</strong>
              <span>{formatAppUsageRangeSubtitle(range)}</span>
            </div>
          </div>
          <KeyUsageTrendChart points={rangeData.trend} selectedKey={selectedKey} />
        </section>

        <section className="app-usage-panel app-usage-ranking-panel">
          <div className="app-usage-panel-title">
            <h2>{rangeLabel(range)}按键排行</h2>
            {rankingScrolled ? (
              <button className="app-usage-ranking-top" title="回到排行顶部" aria-label="回到排行顶部" onClick={() => rankingRef.current?.scrollTo({ top: 0, behavior: "smooth" })} type="button">
                <ChevronUp size={13} />
              </button>
            ) : null}
          </div>
          <div className="app-usage-ranking" onScroll={(event) => setRankingScrolled(event.currentTarget.scrollTop > 0)} ref={rankingRef}>
            {rangeData.keyRows.map((row, index) => (
              <button className={`app-usage-rank-row key-usage-rank-row ${selectedKey === row.key ? "active" : ""}`} key={row.key} onClick={() => selectKey(row.key)} title={`查看 ${keyUsageDisplayName(row.key)} 的按键趋势`} type="button">
                <div>
                  <span>{index + 1}. <KeyUsageRankingKey keyName={row.key} /></span>
                  <strong>{formatKeyCount(row.count)} 次</strong>
                </div>
                <i style={{ "--progress": `${rangeData.maxKeyCount > 0 ? Math.max(4, (row.count / rangeData.maxKeyCount) * 100) : 0}%` } as React.CSSProperties} />
              </button>
            ))}
            {rangeData.keyRows.length === 0 ? <p className="app-usage-empty">等待物理按键输入</p> : null}
          </div>
        </section>
      </div>

      <section className={`key-usage-category-panel ${previewExpanded ? "expanded" : "collapsed"}`}>
        <button className="key-usage-category-heading" onClick={() => {
          setPreviewExpanded((expanded) => !expanded);
          if (previewExpanded) setTrendTarget("__total");
        }} type="button">
          <div>
            <h2>全按键预览</h2>
            <p>按用途聚合，不记录输入内容与按键序列</p>
          </div>
          <span>{formatKeyCount(rangeData.totalCount)} 次 <ChevronDown className={previewExpanded ? "open" : ""} size={13} /></span>
        </button>
        <div className="key-usage-categories">
          {rangeData.categories.map((item) => (
            <article key={item.category}>
              <div>
                <span>{item.label}</span>
                <strong>{formatKeyCount(item.count)}</strong>
              </div>
              <i style={{ "--progress": `${rangeData.totalCount > 0 ? (item.count / rangeData.totalCount) * 100 : 0}%` } as React.CSSProperties} />
            </article>
          ))}
        </div>
        <div className="key-usage-preview-body">
          <div>
            <KeyUsageKeyboardPreview keyCounts={rangeData.keyCounts} maxCount={rangeData.maxKeyCount} selectedKey={selectedKey} onSelect={(key) => selectKey(key, true)} />
            <div className="key-usage-preview-secondary-row">
              <KeyUsageNavigationPreview keyCounts={rangeData.keyCounts} maxCount={rangeData.maxKeyCount} selectedKey={selectedKey} onSelect={(key) => selectKey(key, true)} />
              <KeyUsageNumpadPreview keyCounts={rangeData.keyCounts} maxCount={rangeData.maxKeyCount} selectedKey={selectedKey} onSelect={(key) => selectKey(key, true)} />
              <KeyUsageMousePreview keyCounts={rangeData.keyCounts} maxCount={rangeData.maxKeyCount} selectedKey={selectedKey} onSelect={(key) => selectKey(key, true)} />
            </div>
          </div>
        </div>
      </section>

      <section className="app-usage-setting-card">
        <div>
          <h2>本地数据与隐私</h2>
          <p>仅记录物理按键名称和聚合次数；不保存文本、组合序列、窗口或进程信息</p>
          <p>存储占用：{formatStorageSize(snapshot?.storageBytes ?? 0)}</p>
        </div>
        <button className="secondary-action icon-text-action danger-action" onClick={() => setClearOpen(true)} type="button">
          <Trash2 size={13} />清除统计
        </button>
      </section>

      {clearOpen ? <KeyUsageClearDialog closing={clearClosing} onClose={closeClearDialog} onConfirm={() => void clearUsage()} /> : null}
      {currentToast ? createPortal(<div className="app-toast" key={currentToast.id}>{currentToast.text}</div>, document.body) : null}
    </section>
  );
}

function KeyUsageTrendChart({ points, selectedKey }: { points: KeyUsageTrendPoint[]; selectedKey: string | null }) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ active: boolean; scrollLeft: number; x: number }>({ active: false, scrollLeft: 0, x: 0 });
  const [hoverPoint, setHoverPoint] = useState<{ point: KeyUsageTrendPoint; x: number; y: number } | null>(null);
  const maxCount = Math.max(0, ...points.map((point) => point.count));
  const averagePoints = points.filter((point) => point.elapsed);
  const averageBase = averagePoints.length > 0 ? averagePoints : points;
  const averageCount = averageBase.length > 0
    ? averageBase.reduce((sum, point) => sum + point.count, 0) / averageBase.length
    : 0;
  const chartMax = niceKeyUsageChartMax(Math.max(maxCount, averageCount));
  const ticks = keyUsageChartTicks(chartMax);
  const averageRatio = chartMax > 0 ? averageCount / chartMax : 0;
  const barWidth = points.length <= 7 ? 38 : points.length <= 12 ? 30 : points.length <= 24 ? 22 : 16;
  const canvasWidth = Math.max(300, points.length * barWidth);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const target = canvas;
    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      event.stopPropagation();
      target.scrollLeft += event.deltaY || event.deltaX;
    }
    target.addEventListener("wheel", handleWheel, { passive: false });
    return () => target.removeEventListener("wheel", handleWheel);
  }, []);

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    dragRef.current = {
      active: true,
      scrollLeft: canvas.scrollLeft,
      x: event.clientX,
    };
    canvas.setPointerCapture(event.pointerId);
  }

  function dragCanvas(event: React.PointerEvent<HTMLDivElement>) {
    const canvas = canvasRef.current;
    if (!canvas || !dragRef.current.active) {
      return;
    }
    canvas.scrollLeft = dragRef.current.scrollLeft - (event.clientX - dragRef.current.x);
  }

  function stopDrag(event: React.PointerEvent<HTMLDivElement>) {
    dragRef.current.active = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return (
    <div
      className="app-usage-chart-canvas key-usage-chart-canvas"
      onPointerCancel={stopDrag}
      onPointerDown={startDrag}
      onPointerLeave={(event) => {
        if (dragRef.current.active) {
          stopDrag(event);
        }
      }}
      onPointerMove={dragCanvas}
      onPointerUp={stopDrag}
      ref={canvasRef}
    >
      <div className="app-usage-chart" style={{ minWidth: `${canvasWidth}px` }}>
        <div className="app-usage-chart-guides" aria-hidden="true">
          {ticks.map((tick) => (
            <div className="app-usage-chart-value-line" key={tick.value} style={{ "--line-top": `${100 - tick.ratio * 100}%` } as React.CSSProperties}>
              <span>{formatKeyCount(tick.value)}</span>
            </div>
          ))}
          {averageCount > 0 ? (
            <div className="app-usage-chart-average-line" style={{ "--line-top": `${100 - averageRatio * 100}%` } as React.CSSProperties}>
              <span>平均 {formatKeyCount(averageCount)}</span>
            </div>
          ) : null}
        </div>
        <div className={`app-usage-chart-segments ${points.length === 1 ? "single" : ""}`} aria-hidden="true">
          {points.map((point, index) => <i className={point.axisLabel ? "reference" : ""} key={`${point.label}-${index}`} />)}
        </div>
        <div className={`app-usage-chart-bars ${points.length === 1 ? "single" : ""}`}>
          {points.map((point) => {
            const height = `${Math.max(3, chartMax > 0 ? (point.count / chartMax) * 100 : 0)}%`;
            return (
              <div className="app-usage-chart-bar key-usage-chart-bar" key={point.label} onMouseEnter={(event) => setHoverPoint({ point, x: event.clientX, y: event.clientY })} onMouseLeave={() => setHoverPoint(null)} onMouseMove={(event) => setHoverPoint({ point, x: event.clientX, y: event.clientY })}>
                <span style={{ height }} />
                <small>{point.axisLabel ?? point.label}</small>
              </div>
            );
          })}
        </div>
      </div>
      {hoverPoint ? <KeyUsageChartTooltip hover={hoverPoint} selectedKey={selectedKey} /> : null}
    </div>
  );
}

function KeyUsageChartTooltip({ hover, selectedKey }: { hover: { point: KeyUsageTrendPoint; x: number; y: number }; selectedKey: string | null }) {
  return createPortal(
    <div className="app-usage-chart-tooltip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
      <strong>{hover.point.hoverLabel ?? hover.point.label}：{formatKeyCount(hover.point.count)} 次</strong>
      {!selectedKey && hover.point.topKeys.length > 0 ? <div>{hover.point.topKeys.map((item, index) => <span key={item.key}><em>{index + 1}. {keyUsageDisplayName(item.key)}</em><b>{formatKeyCount(item.count)} 次</b></span>)}</div> : null}
      {!selectedKey && hover.point.topKeys.length === 0 ? <span>暂无按键记录</span> : null}
    </div>, document.body,
  );
}

const KEYBOARD_PREVIEW_ROWS = [
  ["Escape", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "PrintScreen", "ScrollLock"],
  ["Backquote", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "Minus", "Equal", "Backspace"],
  ["Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "BracketLeft", "BracketRight", "Backslash"],
  ["CapsLock", "A", "S", "D", "F", "G", "H", "J", "K", "L", "Semicolon", "Quote", "Enter"],
  ["Shift", "Z", "X", "C", "V", "B", "N", "M", "Comma", "Period", "Slash", "Shift"],
  ["Ctrl", "Win", "Alt", "Space", "Alt", "Ctrl", "ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight"],
];

const NUMPAD_PREVIEW_KEYS = ["NumLock", "NumDivide", "NumMultiply", "NumSubtract", "Num7", "Num8", "Num9", "NumAdd", "Num4", "Num5", "Num6", "Num1", "Num2", "Num3", "Num0", "NumDecimal"];
const NAVIGATION_PREVIEW_KEYS = ["Insert", "Home", "PageUp", "Delete", "End", "PageDown"];

function KeyUsageKeyboardPreview({ keyCounts, maxCount, selectedKey, onSelect }: { keyCounts: Record<string, number>; maxCount: number; selectedKey: string | null; onSelect: (key: string) => void }) {
  return <div className="key-usage-device key-usage-keyboard"><header><Keyboard size={14} /><span>主键盘</span></header><div className="key-usage-keyboard-main">{KEYBOARD_PREVIEW_ROWS.map((row, rowIndex) => <div className="key-usage-key-row" key={rowIndex}>{row.map((key, keyIndex) => <KeyUsagePreviewKey key={`${key}-${keyIndex}`} keyName={key} count={keyCounts[key] ?? 0} maxCount={maxCount} active={selectedKey === key} onSelect={onSelect} />)}</div>)}</div></div>;
}

function KeyUsageNavigationPreview({ keyCounts, maxCount, selectedKey, onSelect }: { keyCounts: Record<string, number>; maxCount: number; selectedKey: string | null; onSelect: (key: string) => void }) {
  return <div className="key-usage-device key-usage-navigation-device"><header><span>导航区</span></header><div className="key-usage-navigation">{NAVIGATION_PREVIEW_KEYS.map((key) => <KeyUsagePreviewKey key={key} keyName={key} count={keyCounts[key] ?? 0} maxCount={maxCount} active={selectedKey === key} onSelect={onSelect} />)}</div></div>;
}

function KeyUsageNumpadPreview({ keyCounts, maxCount, selectedKey, onSelect }: { keyCounts: Record<string, number>; maxCount: number; selectedKey: string | null; onSelect: (key: string) => void }) {
  return <div className="key-usage-device key-usage-numpad-device"><header><Keyboard size={14} /><span>小键盘</span></header><div className="key-usage-numpad">{NUMPAD_PREVIEW_KEYS.map((key) => <KeyUsagePreviewKey key={key} keyName={key} count={keyCounts[key] ?? 0} maxCount={maxCount} active={selectedKey === key} onSelect={onSelect} />)}</div></div>;
}

function KeyUsagePreviewKey({ keyName, count, maxCount, active, onSelect }: { keyName: string; count: number; maxCount: number; active: boolean; onSelect: (key: string) => void }) {
  const intensity = maxCount > 0 ? count / maxCount : 0;
  return <button className={active ? "active" : ""} onClick={() => onSelect(keyName)} style={{ "--heat": `${Math.round(intensity * 78)}%`, "--dark-heat": `${Math.round(Math.sqrt(intensity) * 88)}%` } as React.CSSProperties} title={`${keyUsageDisplayName(keyName)}：${formatKeyCount(count)} 次`} type="button">{keyUsagePreviewLabel(keyName)}</button>;
}

function KeyUsageRankingKey({ keyName }: { keyName: string }) {
  if (!["MouseLeft", "MouseRight", "MouseMiddle"].includes(keyName)) {
    return <kbd>{keyUsageDisplayName(keyName)}</kbd>;
  }
  return (
    <span aria-label={keyUsageDisplayName(keyName)} className={`key-usage-ranking-mouse ${keyName}`} role="img" title={keyUsageDisplayName(keyName)}>
      <span className="mouse-left" />
      <span className="mouse-right" />
      <span className="mouse-wheel" />
      <span className="mouse-palm" />
    </span>
  );
}

function KeyUsageMousePreview({ keyCounts, maxCount, selectedKey, onSelect }: { keyCounts: Record<string, number>; maxCount: number; selectedKey: string | null; onSelect: (key: string) => void }) {
  const heat = (key: string) => `${Math.round((maxCount > 0 ? (keyCounts[key] ?? 0) / maxCount : 0) * 78)}%`;
  const mouseButton = (key: string, label: string, className: string) => <button aria-label={label} className={`${className} ${selectedKey === key ? "active" : ""}`} onClick={() => onSelect(key)} style={{ "--heat": heat(key) } as React.CSSProperties} title={`${label}：${formatKeyCount(keyCounts[key] ?? 0)} 次`} type="button" />;
  return <div className="key-usage-device key-usage-mouse"><header><MousePointer2 size={14} /><span>鼠标</span></header><div className="key-usage-mouse-shell">{mouseButton("MouseLeft", "鼠标左键", "mouse-left")} {mouseButton("MouseRight", "鼠标右键", "mouse-right")} {mouseButton("MouseMiddle", "鼠标中键", "mouse-wheel")}<div className="mouse-palm" aria-hidden="true" /></div></div>;
}

function KeyUsageClearDialog({ closing, onClose, onConfirm }: { closing: boolean; onClose: () => void; onConfirm: () => void }) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section aria-label="清除按键统计" aria-modal="true" className={`update-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <header className="update-dialog-header">
          <div className="update-dialog-icon danger"><Trash2 size={16} /></div>
          <div>
            <h2>清除按键统计</h2>
            <p>所有按键次数与趋势记录将被永久清空。</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClose} type="button">取消</button>
          <button className="primary-action" onClick={onConfirm} type="button">确认清除</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

const APP_USAGE_STATUS_NAME_MAX_FONT_SIZE = 14;
const APP_USAGE_STATUS_NAME_MIN_FONT_SIZE = 8;

function AppUsageStatusText({ label, prefix, value }: { label?: string; prefix?: string; value?: string }) {
  const containerRef = useRef<HTMLElement | null>(null);
  const prefixRef = useRef<HTMLSpanElement | null>(null);
  const measureRef = useRef<HTMLElement | null>(null);
  const [nameFontSize, setNameFontSize] = useState(APP_USAGE_STATUS_NAME_MAX_FONT_SIZE);

  useLayoutEffect(() => {
    if (!prefix || !value) {
      setNameFontSize(APP_USAGE_STATUS_NAME_MAX_FONT_SIZE);
      return;
    }

    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) {
      return;
    }

    let frame = 0;
    const calculate = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const style = window.getComputedStyle(container);
        const gap = Number.parseFloat(style.columnGap || style.gap || "0") || 0;
        const prefixWidth = prefixRef.current?.getBoundingClientRect().width ?? 0;
        const availableWidth = Math.max(0, container.clientWidth - prefixWidth - gap);
        measure.style.fontSize = `${APP_USAGE_STATUS_NAME_MAX_FONT_SIZE}px`;
        const naturalWidth = measure.getBoundingClientRect().width;
        const nextSize = naturalWidth > availableWidth && availableWidth > 0
          ? Math.max(
            APP_USAGE_STATUS_NAME_MIN_FONT_SIZE,
            Math.min(APP_USAGE_STATUS_NAME_MAX_FONT_SIZE, Math.floor((availableWidth / naturalWidth) * APP_USAGE_STATUS_NAME_MAX_FONT_SIZE * 10) / 10),
          )
          : APP_USAGE_STATUS_NAME_MAX_FONT_SIZE;
        setNameFontSize((current) => (Math.abs(current - nextSize) < 0.05 ? current : nextSize));
      });
    };

    calculate();
    const observer = new ResizeObserver(calculate);
    observer.observe(container);
    if (prefixRef.current) {
      observer.observe(prefixRef.current);
    }

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [prefix, value]);

  if (!prefix || !value) {
    return <strong className="app-usage-status-text">{label}</strong>;
  }

  return (
    <strong className="app-usage-status-text" ref={containerRef}>
      <span ref={prefixRef}>{prefix}</span>
      <em style={{ fontSize: nameFontSize }}>{value}</em>
      <em aria-hidden="true" className="app-usage-status-measure" ref={measureRef}>{value}</em>
    </strong>
  );
}

function AppUsageToolPage({ tool }: { tool: Tool }) {
  const [snapshot, setSnapshot] = useState<AppUsageSnapshot | null>(null);
  const [range, setRange] = useState<AppUsageRange>("day");
  const [trendTarget, setTrendTarget] = useState("__total");
  const [clearOpen, setClearOpen] = useState(false);
  const [clearClosing, setClearClosing] = useState(false);
  const [processAliasDrafts, setProcessAliasDrafts] = useState<Record<string, string>>({});
  const [processListCollapsed, setProcessListCollapsed] = useState(false);
  const [processFilter, setProcessFilter] = useState<AppUsageProcessFilter>("all");
  const [processFilterMenuOpen, setProcessFilterMenuOpen] = useState(false);
  const processPanelRef = useRef<HTMLElement | null>(null);
  const { pushToast, toast: currentToast } = useToastQueue();

  const loadSnapshot = useCallback(async () => {
    setSnapshot(await invoke<AppUsageSnapshot>("app_usage_get_snapshot"));
  }, []);

  useEffect(() => {
    void loadSnapshot();
    const timer = window.setInterval(() => void loadSnapshot(), 2000);
    return () => window.clearInterval(timer);
  }, [loadSnapshot]);

  useEffect(() => {
    const ranges: AppUsageRange[] = ["day", "week", "month", "year"];
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isTextInputTarget(event.target) || isHotkeyRecordingTarget(event.target)) {
        return;
      }
      const element = event.target instanceof HTMLElement ? event.target : null;
      if (element?.closest('[role="dialog"]')) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      const currentIndex = ranges.indexOf(range);
      const nextIndex = event.key === "ArrowLeft"
        ? (currentIndex - 1 + ranges.length) % ranges.length
        : (currentIndex + 1) % ranges.length;
      event.preventDefault();
      setRange(ranges[nextIndex]);
      toast(`${event.key === "ArrowLeft" ? "←" : "→"} ${formatAppUsageRangeSubtitle(ranges[nextIndex])}`);
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [range]);

  useEffect(() => {
    if (processListCollapsed) {
      return;
    }
    function handlePointerDown(event: PointerEvent) {
      const panel = processPanelRef.current;
      if (panel && event.target instanceof Node && !panel.contains(event.target)) {
        setProcessListCollapsed(true);
        setProcessFilterMenuOpen(false);
      }
    }
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => window.removeEventListener("pointerdown", handlePointerDown, true);
  }, [processListCollapsed]);

  const rangeData = useMemo(() => buildAppUsageRangeData(snapshot, range, trendTarget), [range, snapshot, trendTarget]);
  const processRows = useMemo(() => buildAppUsageProcessRows(snapshot), [snapshot]);
  const filteredProcessRows = useMemo(
    () => filterAppUsageProcessRows(processRows, processFilter),
    [processFilter, processRows],
  );
  const activeName = snapshot?.activeProcess ? appUsageDisplayName(snapshot.activeProcess, snapshot.aliases) : "";
  const usageStatus = useMemo(() => {
    if (snapshot?.running && snapshot.isAfk && activeName) {
      return { tone: "afk", prefix: "空闲暂停", value: activeName };
    }
    if (snapshot?.running && !snapshot.isAfk && activeName) {
      return { tone: "running", prefix: "正在统计", value: activeName };
    }
    return { tone: "idle", label: "未检测到活跃应用" };
  }, [activeName, snapshot?.isAfk, snapshot?.running]);

  const selectedTrendApp = trendTarget === "__total"
    ? null
    : rangeData.appRows.find((row) => row.processName === trendTarget) ?? null;

  useEffect(() => {
    if (trendTarget === "__total") {
      return;
    }
    if (!rangeData.appRows.some((row) => row.processName === trendTarget)) {
      setTrendTarget("__total");
    }
  }, [rangeData.appRows, trendTarget]);

  function toast(text: string) {
    pushToast(text);
  }

  function closeClearDialog() {
    setClearClosing(true);
    window.setTimeout(() => {
      setClearOpen(false);
      setClearClosing(false);
    }, 180);
  }

  async function clearUsage() {
    const nextSnapshot = await invoke<AppUsageSnapshot>("app_usage_clear");
    setSnapshot(nextSnapshot);
    toast("统计数据已清空");
    closeClearDialog();
  }

  async function updateAfkThreshold(afkThresholdSec: number) {
    const nextSnapshot = await invoke<AppUsageSnapshot>("app_usage_update_settings", {
      patch: { afkThresholdSec },
    });
    setSnapshot(nextSnapshot);
    toast(`离开判定已设为${formatShortMinutes(afkThresholdSec)}`);
  }

  function processAliasValue(row: AppUsageProcessRow) {
    return processAliasDrafts[row.processName] ?? row.alias;
  }

  async function updateProcessAlias(row: AppUsageProcessRow) {
    const alias = processAliasValue(row).trim();
    const nextSnapshot = await invoke<AppUsageSnapshot>("app_usage_update_process", {
      patch: { processName: row.processName, alias },
    });
    setSnapshot(nextSnapshot);
    setProcessAliasDrafts((drafts) => {
      const next = { ...drafts };
      delete next[row.processName];
      return next;
    });
    toast(alias ? "进程名称映射已保存" : "进程名称映射已清除");
  }

  async function updateProcessMonitored(row: AppUsageProcessRow, monitored: boolean) {
    const nextSnapshot = await invoke<AppUsageSnapshot>("app_usage_update_process", {
      patch: { processName: row.processName, monitored },
    });
    setSnapshot(nextSnapshot);
    toast(monitored ? "进程监测已开启" : "进程监测已关闭");
  }

  return (
    <section className="tool-page app-usage-page">
      <header className="app-usage-header">
        <div>
          <div className="app-usage-heading">
            <ChartNoAxesColumn size={22} />
            <h1>{tool.name}</h1>
          </div>
        </div>
        <SegmentedControl
          ariaLabel="统计范围"
          className="app-usage-range"
          onChange={setRange}
          options={["day", "week", "month", "year"].map((value, index) => ({ value: value as AppUsageRange, label: ["日", "周", "月", "年"][index] }))}
          value={range}
        />
      </header>

      <div className="app-usage-summary">
        <article>
          <div><Gauge size={14} />{rangeLabel(range)}总时长</div>
          <strong>{formatUsageDuration(rangeData.totalSeconds)}</strong>
        </article>
        <article>
          <div><Monitor size={14} />{rangeLabel(range)}软件数</div>
          <strong>{rangeData.activeAppCount}</strong>
        </article>
        <article className={`app-usage-status-card ${usageStatus.tone}`}>
          <div className="app-usage-summary-title">
            <span><ChartNoAxesColumn size={14} />统计状态</span>
            <i aria-hidden="true" />
          </div>
          {"prefix" in usageStatus
            ? <AppUsageStatusText prefix={usageStatus.prefix} value={usageStatus.value} />
            : <AppUsageStatusText label={usageStatus.label} />}
        </article>
      </div>

      <div className="app-usage-main-grid">
        <section className="app-usage-panel app-usage-chart-panel">
          <div className="app-usage-panel-title">
            <h2>使用时长趋势</h2>
            <div className="app-usage-trend-reset-slot">
              {trendTarget !== "__total" ? (
                <button className="app-usage-trend-reset" title="切换到总时长" aria-label="切换到总时长" onClick={() => setTrendTarget("__total")} type="button">
                  <RotateCcw size={12} />
                </button>
              ) : null}
            </div>
            <div className="app-usage-trend-controls">
              <strong title={selectedTrendApp?.displayName ?? "总时长"}>{selectedTrendApp?.displayName ?? "总时长"}</strong>
              <span>{formatAppUsageRangeSubtitle(range)}</span>
            </div>
          </div>
          <AppUsageTrendChart points={rangeData.trend} />
        </section>

        <section className="app-usage-panel app-usage-ranking-panel">
          <div className="app-usage-panel-title">
            <h2>{rangeLabel(range)}软件排行</h2>
          </div>
          <div className="app-usage-ranking">
            {rangeData.appRows.map((row, index) => (
              <button
                className={`app-usage-rank-row ${trendTarget === row.processName ? "active" : ""}`}
                key={row.processName}
                onClick={() => setTrendTarget((currentTarget) => currentTarget === row.processName ? "__total" : row.processName)}
                title={`查看 ${row.displayName} 的使用时长趋势`}
                type="button"
              >
                <div>
                  <span>{index + 1}. {row.displayName}</span>
                  <strong>{formatUsageDuration(row.seconds)}</strong>
                </div>
                <i style={{ "--progress": `${rangeData.maxAppSeconds > 0 && row.seconds > 0 ? Math.max(4, (row.seconds / rangeData.maxAppSeconds) * 100) : 0}%` } as React.CSSProperties} />
              </button>
            ))}
            {rangeData.appRows.length === 0 ? <p className="app-usage-empty">暂无统计数据</p> : null}
          </div>
        </section>
      </div>

      <section className="app-usage-setting-card">
        <div>
          <h2>离开状态判定</h2>
          <p>连续无输入达到阈值后暂停累计</p>
        </div>
        <SegmentedControl
          ariaLabel="离开状态判定阈值"
          className="app-usage-afk"
          onChange={(value) => void updateAfkThreshold(value)}
          options={[60, 180, 300, 600, 900, 1800].map((value) => ({ value, label: formatShortMinutes(value) }))}
          value={snapshot?.settings.afkThresholdSec ?? 300}
        />
      </section>

      <section className={processListCollapsed ? "app-usage-process-panel collapsed" : "app-usage-process-panel"} ref={processPanelRef}>
        <div
          aria-expanded={!processListCollapsed}
          className="app-usage-process-heading"
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setProcessListCollapsed((value) => !value);
              setProcessFilterMenuOpen(false);
            }
          }}
          onClick={() => {
            setProcessListCollapsed((value) => !value);
            setProcessFilterMenuOpen(false);
          }}
          role="button"
          tabIndex={0}
        >
          <div>
            <h2>本地已记录进程管理</h2>
            <p>为历史进程设置显示名称，关闭监测后将不再检测和累计该进程</p>
          </div>
          <div className="app-usage-process-heading-actions">
            {!processListCollapsed ? (
              <div className="app-usage-process-filter-menu" onClick={(event) => event.stopPropagation()}>
                <button
                  aria-expanded={processFilterMenuOpen}
                  aria-haspopup="menu"
                  className="app-usage-process-filter-trigger"
                  onClick={() => setProcessFilterMenuOpen((value) => !value)}
                  type="button"
                >
                  <span>{appUsageProcessFilterLabel(processFilter)}</span>
                  <ChevronRight className={processFilterMenuOpen ? "open" : ""} size={12} />
                </button>
                {processFilterMenuOpen ? (
                  <div className="app-usage-process-filter-popover" role="menu">
                    {([
                      ["all", "全部"],
                      ["mapped", "已配置映射"],
                      ["unmapped", "未配置映射"],
                      ["monitored", "监测"],
                      ["ignored", "忽略"],
                    ] as Array<[AppUsageProcessFilter, string]>).map(([value, label]) => (
                      <button
                        className={processFilter === value ? "active" : ""}
                        key={value}
                        onClick={() => {
                          setProcessFilter(value);
                          setProcessFilterMenuOpen(false);
                        }}
                        role="menuitemradio"
                        type="button"
                      >
                        <span>{label}</span>
                        {processFilter === value ? <Check size={12} /> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            <span>{filteredProcessRows.length}/{processRows.length} 个进程</span>
            <ChevronRight className={processListCollapsed ? "" : "open"} size={13} />
          </div>
        </div>
        <div className="app-usage-process-body">
          <div>
            <div className="app-usage-process-list">
              {filteredProcessRows.map((row) => {
                const aliasValue = processAliasValue(row);
                const aliasChanged = aliasValue.trim() !== row.alias;
                return (
                  <div className={aliasChanged ? "app-usage-process-row saving" : "app-usage-process-row"} key={row.processName}>
                    <div className="app-usage-process-identity">
                      <strong>{row.displayName}</strong>
                      <span><i>总时长</i><b>{formatUsageDuration(row.seconds)}</b></span>
                    </div>
                    <input
                      aria-label={`${row.processName} display name`}
                      onChange={(event) => setProcessAliasDrafts((drafts) => ({ ...drafts, [row.processName]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && aliasChanged) {
                          void updateProcessAlias(row);
                        }
                      }}
                      placeholder={row.processName}
                      type="text"
                      value={aliasValue}
                    />
                    <button
                      className={aliasChanged ? "secondary-action app-usage-process-save visible" : "secondary-action app-usage-process-save"}
                      disabled={!aliasChanged}
                      onClick={() => void updateProcessAlias(row)}
                      title="保存名称映射"
                      type="button"
                    >
                      保存
                    </button>
                    <label className="app-usage-process-toggle">
                      <input
                        checked={row.monitored}
                        onChange={(event) => void updateProcessMonitored(row, event.currentTarget.checked)}
                        type="checkbox"
                      />
                      <span>{row.monitored ? "监测" : "忽略"}</span>
                    </label>
                  </div>
                );
              })}
              {filteredProcessRows.length === 0 ? <p className="app-usage-empty">暂无匹配进程</p> : null}
            </div>
          </div>
        </div>
      </section>

      <section className="app-usage-setting-card">
        <div>
          <h2>本地数据管理</h2>
          <p>仅记录进程名和累计时长，不记录窗口标题或文件路径</p>
          <p>存储占用：{formatStorageSize(snapshot?.storageBytes ?? 0)}</p>
        </div>
        <button className="secondary-action icon-text-action danger-action" onClick={() => setClearOpen(true)} type="button">
          <Trash2 size={13} />清除统计
        </button>
      </section>

      {clearOpen ? <AppUsageClearDialog closing={clearClosing} onClose={closeClearDialog} onConfirm={() => void clearUsage()} /> : null}
      {currentToast ? createPortal(<div className="app-toast" key={currentToast.id}>{currentToast.text}</div>, document.body) : null}
    </section>
  );
}

function AppUsageTrendChart({ points }: { points: AppUsageTrendPoint[] }) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ active: boolean; scrollLeft: number; x: number }>({ active: false, scrollLeft: 0, x: 0 });
  const [hoverPoint, setHoverPoint] = useState<{ point: AppUsageTrendPoint; x: number; y: number } | null>(null);
  const pointSeconds = points.map((point) => point.seconds);
  const maxSeconds = Math.max(0, ...pointSeconds);
  const averagePoints = points.filter((point) => point.elapsed);
  const averageBase = averagePoints.length > 0 ? averagePoints : points;
  const averageSeconds = averageBase.length > 0
    ? averageBase.reduce((sum, point) => sum + point.seconds, 0) / averageBase.length
    : 0;
  const chartMaxSeconds = niceAppUsageChartMax(Math.max(maxSeconds, averageSeconds));
  const valueTicks = appUsageChartTicks(chartMaxSeconds);
  const averageRatio = chartMaxSeconds > 0 ? averageSeconds / chartMaxSeconds : 0;
  const barWidth = points.length <= 1 ? 58 : points.length <= 7 ? 38 : points.length <= 12 ? 30 : points.length <= 24 ? 22 : 16;
  const canvasWidth = Math.max(300, points.length * barWidth);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const target = canvas;
    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      event.stopPropagation();
      target.scrollLeft += event.deltaY || event.deltaX;
    }
    target.addEventListener("wheel", handleWheel, { passive: false });
    return () => target.removeEventListener("wheel", handleWheel);
  }, []);

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    dragRef.current = {
      active: true,
      scrollLeft: canvas.scrollLeft,
      x: event.clientX,
    };
    canvas.setPointerCapture(event.pointerId);
  }

  function dragCanvas(event: React.PointerEvent<HTMLDivElement>) {
    const canvas = canvasRef.current;
    if (!canvas || !dragRef.current.active) {
      return;
    }
    canvas.scrollLeft = dragRef.current.scrollLeft - (event.clientX - dragRef.current.x);
  }

  function stopDrag(event: React.PointerEvent<HTMLDivElement>) {
    dragRef.current.active = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function moveTooltip(event: React.MouseEvent<HTMLDivElement>, point: AppUsageTrendPoint) {
    setHoverPoint({ point, x: event.clientX, y: event.clientY });
  }

  return (
    <div
      className="app-usage-chart-canvas"
      onPointerCancel={stopDrag}
      onPointerDown={startDrag}
      onPointerLeave={(event) => {
        if (dragRef.current.active) {
          stopDrag(event);
        }
      }}
      onPointerMove={dragCanvas}
      onPointerUp={stopDrag}
      ref={canvasRef}
    >
      <div className="app-usage-chart" style={{ minWidth: `${canvasWidth}px` }}>
        <div className="app-usage-chart-guides" aria-hidden="true">
          {valueTicks.map((tick) => (
            <div className="app-usage-chart-value-line" key={tick.value} style={{ "--line-top": `${100 - tick.ratio * 100}%` } as React.CSSProperties}>
              <span>{tick.label}</span>
            </div>
          ))}
          {averageSeconds > 0 ? (
            <div className="app-usage-chart-average-line" style={{ "--line-top": `${100 - averageRatio * 100}%` } as React.CSSProperties}>
              <span>平均 {formatCompactUsageDuration(averageSeconds)}</span>
            </div>
          ) : null}
        </div>
        <div className={`app-usage-chart-segments ${points.length === 1 ? "single" : ""}`} aria-hidden="true">
          {points.map((point, index) => (
            <i className={point.axisLabel ? "reference" : ""} key={`${point.label}-${index}`} />
          ))}
        </div>
        <div className={`app-usage-chart-bars ${points.length === 1 ? "single" : ""}`}>
          {points.map((point) => {
            const height = `${Math.max(3, chartMaxSeconds > 0 ? (point.seconds / chartMaxSeconds) * 100 : 0)}%`;
            return (
            <div
              className="app-usage-chart-bar"
              key={point.label}
              onMouseEnter={(event) => moveTooltip(event, point)}
              onMouseLeave={() => setHoverPoint(null)}
              onMouseMove={(event) => moveTooltip(event, point)}
              style={{ "--bar-height": height } as React.CSSProperties}
            >
                <span style={{ height }} />
                <small>{point.axisLabel ?? point.label}</small>
              </div>
            );
          })}
        </div>
      </div>
      {hoverPoint ? <AppUsageChartTooltip hover={hoverPoint} /> : null}
    </div>
  );
}

function AppUsageChartTooltip({ hover }: { hover: { point: AppUsageTrendPoint; x: number; y: number } }) {
  return createPortal(
    <div className="app-usage-chart-tooltip" style={{ left: hover.x + 12, top: hover.y + 12 }}>
      <strong>{hover.point.hoverLabel ?? hover.point.label}：{formatUsageDuration(hover.point.seconds)}</strong>
      {!hover.point.targeted && hover.point.topApps.length > 0 ? (
        <div>
          {hover.point.topApps.map((app, index) => (
            <span key={`${app.displayName}-${index}`}>
              <em>{index + 1}. {app.displayName}</em>
              <b>{formatUsageDuration(app.seconds)}</b>
            </span>
          ))}
        </div>
      ) : !hover.point.targeted ? <span>暂无软件记录</span> : null}
    </div>,
    document.body,
  );
}

function AppUsageClearDialog({ closing, onClose, onConfirm }: { closing: boolean; onClose: () => void; onConfirm: () => void }) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section aria-label="清除软件统计" aria-modal="true" className={`update-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <header className="update-dialog-header">
          <div className="update-dialog-icon danger"><Trash2 size={16} /></div>
          <div>
            <h2>清除统计</h2>
            <p>将清空所有软件使用时长记录，设置会保留。</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClose} type="button">取消</button>
          <button className="primary-action" onClick={onConfirm} type="button">确认清除</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardToolPage({ appHotkeys, setAppSnapshot, tool, tools }: {
  appHotkeys: Tool[];
  setAppSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
  tool: Tool;
  tools: Tool[];
}) {
  const [snapshot, setSnapshot] = useState<ClipboardSnapshot | null>(null);
  const [tab, setTab] = useState<"history" | "pinned">("history");
  const [entries, setEntries] = useState<ClipboardEntry[]>([]);
  const [trashEntries, setTrashEntries] = useState<ClipboardEntry[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pageAnimating, setPageAnimating] = useState(false);
  const [entryTotal, setEntryTotal] = useState(0);
  const { pushToast, toast: currentToast } = useToastQueue();
  const [hotkeyNotice, setHotkeyNotice] = useState<HotkeyNotice | null>(null);
  const [hotkeyNoticeClosing, setHotkeyNoticeClosing] = useState(false);
  const [manualTitle, setManualTitle] = useState("");
  const [manualText, setManualText] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashPage, setTrashPage] = useState(0);
  const [trashTotal, setTrashTotal] = useState(0);
  const [trashClearOpen, setTrashClearOpen] = useState(false);
  const [trashClearClosing, setTrashClearClosing] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [detailEntry, setDetailEntry] = useState<ClipboardEntry | null>(null);
  const [extractEntry, setExtractEntry] = useState<ClipboardEntry | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [openActionId, setOpenActionId] = useState<string | null>(null);
  const [selectedTokens, setSelectedTokens] = useState<number[]>([]);
  const [closingDialog, setClosingDialog] = useState<"settings" | "trash" | "manual" | "detail" | "extract" | null>(null);
  const entryNodeMapRef = useRef(new Map<string, HTMLElement>());
  const previousEntryRectsRef = useRef(new Map<string, DOMRect>());
  const previousEntryOrderRef = useRef<string[]>([]);
  const listTransitionRef = useRef(false);
  const listTransitionFrameRef = useRef<number | null>(null);
  const listTransitionTimerRef = useRef<number | null>(null);
  const listTransitionFallbackTimerRef = useRef<number | null>(null);
  const selectedEntries = useMemo(() => entries.filter((entry) => selectedIds.has(entry.id)), [entries, selectedIds]);
  const allEntriesSelected = entries.length > 0 && entries.every((entry) => selectedIds.has(entry.id));
  const pageCount = Math.max(1, Math.ceil(entryTotal / CLIPBOARD_PAGE_SIZE));
  const trashPageCount = Math.max(1, Math.ceil(trashTotal / CLIPBOARD_PAGE_SIZE));
  const extractTokens = useMemo(() => extractClipboardTokens(extractEntry?.text ?? ""), [extractEntry]);
  // activeTool 是进入页面时的快照，快捷键保存后需读实时的 tools 才能刷新。
  const currentHotkey = tools.find((item) => item.id === "clipboard")?.hotkey ?? tool.hotkey;
  const currentHotkeyKind = tools.find((item) => item.id === "clipboard")?.hotkeyKind ?? tool.hotkeyKind;
  const currentHotkeyError = tools.find((item) => item.id === "clipboard")?.hotkeyError ?? null;
  // 冲突检查需要其它工具与软件级动作的当前快捷键；剪贴板自己的行由设置弹窗单独渲染。
  const hotkeyTargets: HotkeyRowTarget[] = [
    ...appHotkeys
      .filter((item) => item.supportsHotkey)
      .map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
    ...tools
      .filter((item) => item.supportsHotkey && item.id !== "clipboard")
      .map((item) => ({ id: item.id, name: item.name, hotkey: item.hotkey, kind: item.hotkeyKind, error: item.hotkeyError })),
  ];

  const loadClipboard = useCallback(async () => {
    const [nextSnapshot, result] = await Promise.all([
      invoke<ClipboardSnapshot>("clipboard_get_snapshot"),
      invoke<ClipboardQueryResult>("clipboard_query", {
        input: { scope: tab, search, offset: page * CLIPBOARD_PAGE_SIZE, limit: CLIPBOARD_PAGE_SIZE },
      }),
    ]);
    setSnapshot(nextSnapshot);
    setEntries(result.entries);
    setEntryTotal(result.total);
  }, [page, search, tab]);

  useEffect(() => {
    void loadClipboard();
    const timer = window.setInterval(() => void loadClipboard(), 1200);
    return () => window.clearInterval(timer);
  }, [loadClipboard]);

  useEffect(() => {
    setSelectedIds(new Set());
    setOpenActionId(null);
    setPage(0);
  }, [tab, search]);

  useEffect(() => {
    if (page > 0 && page >= pageCount) {
      setPage(pageCount - 1);
    }
  }, [page, pageCount]);

  useEffect(() => {
    return () => {
      if (listTransitionFrameRef.current !== null) {
        window.cancelAnimationFrame(listTransitionFrameRef.current);
      }
      if (listTransitionTimerRef.current !== null) {
        window.clearTimeout(listTransitionTimerRef.current);
      }
      if (listTransitionFallbackTimerRef.current !== null) {
        window.clearTimeout(listTransitionFallbackTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const previousRects = previousEntryRectsRef.current;
    const previousOrder = previousEntryOrderRef.current;
    const nextOrder = entries.map((entry) => entry.id);
    const orderChanged = previousOrder.length !== nextOrder.length || previousOrder.some((id, index) => id !== nextOrder[index]);
    const nextRects = new Map<string, DOMRect>();

    entryNodeMapRef.current.forEach((node, id) => {
      nextRects.set(id, node.getBoundingClientRect());
    });

    if (listTransitionRef.current) {
      previousEntryRectsRef.current = nextRects;
      previousEntryOrderRef.current = nextOrder;
      listTransitionRef.current = false;
      return;
    }

    if (orderChanged) {
      nextRects.forEach((nextRect, id) => {
        const previousRect = previousRects.get(id);
        const node = entryNodeMapRef.current.get(id);
        if (!previousRect || !node) {
          return;
        }
        const deltaY = previousRect.top - nextRect.top;
        if (Math.abs(deltaY) < 1) {
          return;
        }
        node.animate(
          [
            { transform: `translateY(${deltaY}px)` },
            { transform: "translateY(0)" },
          ],
          { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      });
    }

    previousEntryRectsRef.current = nextRects;
    previousEntryOrderRef.current = nextOrder;
  }, [entries]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isTextInputTarget(event.target) || isHotkeyRecordingTarget(event.target)) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        if (settingsOpen || manualOpen || detailEntry || extractEntry || trashOpen) {
          return;
        }
        if (entries.length === 0) {
          return;
        }
        event.preventDefault();
        toggleSelectAll();
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      if (settingsOpen || manualOpen || detailEntry || extractEntry) {
        return;
      }

      const direction = event.key === "ArrowLeft" ? -1 : 1;
      const currentPage = trashOpen ? trashPage : page;
      const currentPageCount = trashOpen ? trashPageCount : pageCount;
      const nextPage = Math.max(0, Math.min(currentPage + direction, currentPageCount - 1));
      if (nextPage === currentPage) {
        return;
      }

      event.preventDefault();
      toast(`${event.key === "ArrowLeft" ? "←" : "→"} ${event.key === "ArrowLeft" ? "上一页" : "下一页"}`);
      if (trashOpen) {
        void changeTrashPage(nextPage);
      } else {
        changePage(nextPage);
      }
    }

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [detailEntry, entries, extractEntry, manualOpen, page, pageCount, settingsOpen, trashOpen, trashPage, trashPageCount]);

  function registerEntryNode(id: string, node: HTMLElement | null) {
    if (node) {
      entryNodeMapRef.current.set(id, node);
    } else {
      entryNodeMapRef.current.delete(id);
    }
  }

  function closeOpenActionsOnScroll() {
    if (openActionId) {
      setOpenActionId(null);
    }
  }

  async function loadTrash(page = trashPage) {
    const result = await invoke<ClipboardQueryResult>("clipboard_query", {
      input: { scope: "trash", search: "", offset: page * CLIPBOARD_PAGE_SIZE, limit: CLIPBOARD_PAGE_SIZE },
    });
    setTrashEntries(result.entries);
    setTrashTotal(result.total);
  }

  function toast(text: string) {
    pushToast(text);
  }

  function closeClipboardDialog(dialog: "settings" | "trash" | "manual" | "detail" | "extract") {
    setClosingDialog(dialog);
    window.setTimeout(() => {
      if (dialog === "settings") {
        setSettingsOpen(false);
      } else if (dialog === "trash") {
        setTrashOpen(false);
      } else if (dialog === "manual") {
        setManualOpen(false);
      } else if (dialog === "detail") {
        setDetailEntry(null);
      } else {
        setExtractEntry(null);
        setSelectedTokens([]);
      }
      setClosingDialog(null);
    }, 180);
  }

  function showHotkeyNotice(nextNotice: HotkeyNotice) {
    setHotkeyNoticeClosing(false);
    setHotkeyNotice(nextNotice);
  }

  function closeHotkeyNotice() {
    setHotkeyNoticeClosing(true);
    window.setTimeout(() => {
      setHotkeyNotice(null);
      setHotkeyNoticeClosing(false);
    }, 180);
  }

  function toggleSelect(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedIds(allEntriesSelected ? new Set() : new Set(entries.map((entry) => entry.id)));
  }

  function playListTransition() {
    listTransitionRef.current = true;
    if (listTransitionFrameRef.current !== null) {
      window.cancelAnimationFrame(listTransitionFrameRef.current);
    }
    if (listTransitionTimerRef.current !== null) {
      window.clearTimeout(listTransitionTimerRef.current);
    }
    if (listTransitionFallbackTimerRef.current !== null) {
      window.clearTimeout(listTransitionFallbackTimerRef.current);
    }
    setPageAnimating(false);
    listTransitionFrameRef.current = window.requestAnimationFrame(() => {
      setPageAnimating(true);
      listTransitionTimerRef.current = window.setTimeout(() => {
        setPageAnimating(false);
      }, 180);
      listTransitionFallbackTimerRef.current = window.setTimeout(() => {
        listTransitionRef.current = false;
      }, 700);
    });
  }

  function changePage(nextPage: number) {
    const safePage = Math.max(0, Math.min(nextPage, pageCount - 1));
    if (safePage === page) {
      return;
    }
    playListTransition();
    setPage(safePage);
    setSelectedIds(new Set());
    setOpenActionId(null);
  }

  function changeTab(nextTab: "history" | "pinned") {
    if (nextTab === tab) {
      return;
    }
    playListTransition();
    setTab(nextTab);
    setPage(0);
    setSelectedIds(new Set());
    setOpenActionId(null);
  }

  async function openTrash() {
    setTrashPage(0);
    await loadTrash(0);
    setTrashOpen(true);
  }

  async function restoreTrashEntries(ids: string[]) {
    if (ids.length === 0) {
      return;
    }
    await invoke("clipboard_restore", { ids });
    toast(`已恢复${ids.length}个记录`);
    await loadTrash(trashPage);
    await loadClipboard();
  }

  async function purgeTrashEntries(ids: string[]) {
    if (ids.length === 0) {
      return;
    }
    await invoke("clipboard_purge", { ids });
    toast(`已彻底删除${ids.length}个记录`);
    await loadTrash(trashPage);
    await loadClipboard();
  }

  async function clearTrash() {
    const removed = await invoke<number>("clipboard_purge_trash");
    toast(removed > 0 ? `已清空回收站，共${removed}个记录` : "回收站已为空");
    setSelectedIds(new Set());
    await loadTrash(0);
    setTrashPage(0);
    await loadClipboard();
  }

  function closeTrashClearConfirm() {
    setTrashClearClosing(true);
    window.setTimeout(() => {
      setTrashClearOpen(false);
      setTrashClearClosing(false);
    }, 180);
  }

  async function confirmClearTrash() {
    closeTrashClearConfirm();
    await clearTrash();
  }

  async function changeTrashPage(page: number) {
    const safePage = Math.max(0, Math.min(page, Math.max(0, Math.ceil(trashTotal / CLIPBOARD_PAGE_SIZE) - 1)));
    setTrashPage(safePage);
    await loadTrash(safePage);
  }

  async function copyEntry(entry: ClipboardEntry) {
    const result = await invoke<{ message: string }>("clipboard_copy", { id: entry.id });
    toast(result.message || "已复制");
    await loadClipboard();
  }

  async function togglePinned(entry: ClipboardEntry) {
    await invoke("clipboard_update_entry", {
      id: entry.id,
      patch: { pinned: !entry.pinnedAt },
    });
    toast(entry.pinnedAt ? "已取消固定" : "已固定");
    await loadClipboard();
  }

  async function pinSelected() {
    const count = selectedEntries.length;
    await Promise.all(selectedEntries.map((entry) => invoke("clipboard_update_entry", {
      id: entry.id,
      patch: { pinned: tab !== "pinned" },
    })));
    setSelectedIds(new Set());
    toast(tab === "pinned" ? `已取消固定${count}个记录` : `已固定${count}个记录`);
    await loadClipboard();
  }

  async function deleteEntry(entry: ClipboardEntry) {
    await invoke("clipboard_delete", { ids: [entry.id] });
    toast("已移入回收站");
    await loadClipboard();
  }

  async function deleteSelected() {
    const count = selectedEntries.length;
    await invoke("clipboard_delete", { ids: selectedEntries.map((entry) => entry.id) });
    setSelectedIds(new Set());
    toast(`已删除${count}个记录`);
    await loadClipboard();
  }

  async function copyExtractedTokens() {
    if (selectedTokens.length === 0) {
      return;
    }
    const ordered = selectedTokens.slice().sort((left, right) => left - right);
    const first = extractTokens[ordered[0]];
    const last = extractTokens[ordered[ordered.length - 1]];
    if (!first || !last) {
      return;
    }
    const source = extractEntry?.text ?? "";
    const start = ordered[0] === 0 ? 0 : first.start;
    const end = ordered[ordered.length - 1] === extractTokens.length - 1 ? source.length : last.end;
    const text = source.slice(start, end);
    const result = await invoke<{ message: string }>("clipboard_copy_derived_text", { text });
    closeClipboardDialog("extract");
    toast(result.message || "已复制提取内容");
  }

  async function createManual() {
    if (!manualText.trim()) {
      return;
    }
    await invoke("clipboard_create_manual", {
      title: manualTitle.trim(),
      text: manualText,
    });
    setManualTitle("");
    setManualText("");
    setTab("pinned");
    closeClipboardDialog("manual");
    toast("已新增固定文本");
    await loadClipboard();
  }

  async function updateClipboardSettings(patch: Partial<ClipboardSettings>) {
    setSnapshot(await invoke<ClipboardSnapshot>("clipboard_update_settings", { patch }));
    await loadClipboard();
  }

  function closeOpenActionsFromOutside(event: React.PointerEvent<HTMLElement>) {
    if (!openActionId) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      setOpenActionId(null);
      return;
    }
    const openCard = target.closest(".clipboard-entry-card.actions-open");
    if (!openCard) {
      setOpenActionId(null);
    }
  }

  return (
    <section className="tool-page clipboard-page" onPointerDownCapture={closeOpenActionsFromOutside}>
      <div className="clipboard-fixed-region">
        <div className="clipboard-page-header">
          <div className="clipboard-page-title">
            <ClipboardList size={22} />
            <div>
            <h1>剪贴板</h1>
            <p>本地纯文本历史与固定片段。</p>
            </div>
          </div>
          <div className={`clipboard-header-actions ${selectedEntries.length > 0 ? "selecting" : ""}`}>
            {selectedEntries.length > 0 ? (
              <div className="clipboard-bulk-actions">
                <button className="clipboard-bulk-action" onClick={toggleSelectAll} type="button">
                  {allEntriesSelected ? "取消全选" : `全选 [${selectedEntries.length}/${entries.length}]`}
                </button>
                <button className="clipboard-bulk-action" onClick={() => void pinSelected()} type="button">
                  <Pin size={12} />{tab === "pinned" ? "取消固定" : "固定选中"}
                </button>
                <button className="clipboard-bulk-action danger" onClick={() => void deleteSelected()} type="button">
                  <Trash2 size={12} />删除选中
                </button>
              </div>
            ) : tab === "pinned" ? (
              <button className="clipboard-add-action" onClick={() => setManualOpen(true)} type="button">
                <Plus size={12} />新增
              </button>
            ) : null}
            <button className="clipboard-square-action" title="回收站" onClick={() => void openTrash()} type="button">
              <Trash2 size={15} />
              {(snapshot?.stats.trashCount ?? 0) > 0 ? <span>{snapshot?.stats.trashCount}</span> : null}
            </button>
            <button className="clipboard-square-action" title="设置" onClick={() => setSettingsOpen(true)} type="button">
              <Settings size={15} />
            </button>
          </div>
        </div>

        <div className="clipboard-toolbar">
          <div className={`clipboard-tabs ${tab === "pinned" ? "pinned" : "history"}`}>
            <span className="clipboard-tab-indicator" />
            <button className={tab === "history" ? "active" : ""} onClick={() => changeTab("history")} type="button"><FileText size={13} />历史</button>
            <button className={tab === "pinned" ? "active" : ""} onClick={() => changeTab("pinned")} type="button"><Pin size={13} />固定</button>
            {snapshot ? (
              <div className="clipboard-stats-popover" role="tooltip">
                <div className="clipboard-stats-title"><Info size={13} />剪贴板统计</div>
                <dl>
                  <div><dt>历史</dt><dd>{snapshot.stats.historyCount}</dd></div>
                  <div><dt>固定</dt><dd>{snapshot.stats.pinnedCount}</dd></div>
                  <div><dt>回收站</dt><dd>{snapshot.stats.trashCount}</dd></div>
                  <div><dt>实际使用量</dt><dd>{formatStorageSize(snapshot.stats.storageBytes)}</dd></div>
                </dl>
              </div>
            ) : null}
          </div>
          <label className="clipboard-search">
            <Search size={13} />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={tab === "history" ? "搜索历史文本" : "搜索固定片段"} />
          </label>
          <div className="clipboard-pagination">
            <button aria-label="上一页" disabled={page <= 0} onClick={() => changePage(page - 1)} type="button"><ChevronLeft size={13} /></button>
            <span>{page + 1} / {pageCount}</span>
            <button aria-label="下一页" disabled={page >= pageCount - 1} onClick={() => changePage(page + 1)} type="button"><ChevronRight size={13} /></button>
          </div>
        </div>
      </div>

      <div className={`clipboard-entry-list ${pageAnimating ? "page-switching" : ""}`} onScroll={closeOpenActionsOnScroll}>
        {entries.map((entry) => (
          <ClipboardEntryCard
            actionsOpen={openActionId === entry.id}
            entry={entry}
            key={entry.id}
            onCopy={() => void copyEntry(entry)}
            onDelete={() => void deleteEntry(entry)}
            onOpenActions={(open) => setOpenActionId(open ? entry.id : null)}
            onOpenDetail={() => setDetailEntry(entry)}
            onOpenExtract={() => {
              setSelectedTokens([]);
              setExtractEntry(entry);
              setOpenActionId(null);
            }}
            onPrimary={() => setDetailEntry(entry)}
            onSelect={() => toggleSelect(entry.id)}
            onTogglePinned={() => void togglePinned(entry)}
            registerNode={(node) => registerEntryNode(entry.id, node)}
            selectMode={selectedEntries.length > 0}
            selected={selectedIds.has(entry.id)}
          />
        ))}
        {entries.length === 0 ? <p className="clipboard-empty">暂无内容</p> : null}
      </div>

      {settingsOpen && snapshot ? (
        <ClipboardSettingsDialog
          closing={closingDialog === "settings"}
          hotkeyTargets={hotkeyTargets}
          onClearHistory={() => void invoke("clipboard_clear_history").then(async () => {
            toast("已移入回收站");
            await loadClipboard();
          })}
          onClose={() => closeClipboardDialog("settings")}
          onNotice={showHotkeyNotice}
          onUpdateSettings={updateClipboardSettings}
          setSnapshot={setAppSnapshot}
          snapshot={snapshot}
          tool={{ ...tool, hotkey: currentHotkey, hotkeyKind: currentHotkeyKind, hotkeyError: currentHotkeyError }}
        />
      ) : null}

      {trashOpen ? (
        <ClipboardTrashDialog
          closing={closingDialog === "trash"}
          entries={trashEntries}
          keyboardBlocked={Boolean(detailEntry || extractEntry || settingsOpen || manualOpen)}
          page={trashPage}
          total={trashTotal}
          onClose={() => closeClipboardDialog("trash")}
          onOpenDetail={(entry) => setDetailEntry(entry)}
          onPageChange={(page) => void changeTrashPage(page)}
          onClearAll={() => setTrashClearOpen(true)}
          onPurge={(ids) => void purgeTrashEntries(ids)}
          onRestore={(ids) => void restoreTrashEntries(ids)}
        />
      ) : null}

      {trashClearOpen ? (
        <ClipboardTrashClearDialog
          closing={trashClearClosing}
          onClose={closeTrashClearConfirm}
          onConfirm={() => void confirmClearTrash()}
        />
      ) : null}

      {manualOpen ? (
        <ClipboardManualDialog
          closing={closingDialog === "manual"}
          manualText={manualText}
          manualTitle={manualTitle}
          onChangeText={setManualText}
          onChangeTitle={setManualTitle}
          onClose={() => closeClipboardDialog("manual")}
          onCreate={() => void createManual()}
        />
      ) : null}

      {detailEntry ? (
        <ClipboardDetailDialog
          closing={closingDialog === "detail"}
          entry={detailEntry}
          onClose={() => closeClipboardDialog("detail")}
        />
      ) : null}

      {extractEntry ? (
        <ClipboardExtractDialog
          closing={closingDialog === "extract"}
          entry={extractEntry}
          selectedTokens={selectedTokens}
          tokens={extractTokens}
          onClose={() => closeClipboardDialog("extract")}
          onConfirm={() => void copyExtractedTokens()}
          onToggle={(index) => setSelectedTokens((current) => current.includes(index) ? current.filter((item) => item !== index) : [...current, index])}
        />
      ) : null}

      {hotkeyNotice ? <HotkeyNoticeDialog closing={hotkeyNoticeClosing} notice={hotkeyNotice} onClose={closeHotkeyNotice} /> : null}

      {currentToast ? createPortal(<div className="app-toast clipboard-toast" key={currentToast.id}>{currentToast.text}</div>, document.body) : null}
    </section>
  );
}

function ClipboardSettingsDialog({
  closing,
  hotkeyTargets,
  snapshot,
  tool,
  onClearHistory,
  onClose,
  onNotice,
  onUpdateSettings,
  setSnapshot,
}: {
  closing: boolean;
  hotkeyTargets: HotkeyRowTarget[];
  snapshot: ClipboardSnapshot;
  tool: Tool;
  onClearHistory: () => void;
  onClose: () => void;
  onNotice: (notice: HotkeyNotice) => void;
  onUpdateSettings: (patch: Partial<ClipboardSettings>) => Promise<void>;
  setSnapshot: React.Dispatch<React.SetStateAction<AppSnapshot | null>>;
}) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section className={`update-dialog clipboard-modal clipboard-settings-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="剪贴板设置">
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><Settings size={16} /></div>
          <div>
            <h2>剪贴板设置</h2>
            <p>监听、保留策略、快捷弹窗与本地数据。</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <div className="clipboard-modal-body">
          <ToggleRow
            checked={snapshot.settings.listening}
            description="关闭后不再记录外部复制，已有历史仍可使用"
            label="全局监听"
            onChange={(value) => void onUpdateSettings({ listening: value })}
          />
          <div className="clipboard-setting-grid">
            <label>
              保存天数
              <select value={snapshot.settings.retentionDays} onChange={(event) => void onUpdateSettings({ retentionDays: Number(event.target.value) })}>
                <option value={7}>7 天</option>
                <option value={30}>30 天</option>
                <option value={90}>90 天</option>
                <option value={365}>365 天</option>
              </select>
            </label>
            <label>
              单条长度
              <select value={snapshot.settings.maxTextBytes} onChange={(event) => void onUpdateSettings({ maxTextBytes: Number(event.target.value) })}>
                <option value={10 * 1024}>10 KB</option>
                <option value={100 * 1024}>100 KB</option>
                <option value={1024 * 1024}>1 MB</option>
              </select>
            </label>
            <label>
              弹窗宽度
              <span className="clipboard-range-control">
                <input type="range" min={280} max={560} step={10} value={snapshot.settings.panelWidth} onChange={(event) => void onUpdateSettings({ panelWidth: Number(event.target.value) })} />
                <span>{snapshot.settings.panelWidth}px</span>
              </span>
            </label>
            <label>
              弹窗高度
              <span className="clipboard-range-control">
                <input type="range" min={300} max={900} step={10} value={snapshot.settings.panelHeight} onChange={(event) => void onUpdateSettings({ panelHeight: Number(event.target.value) })} />
                <span>{snapshot.settings.panelHeight}px</span>
              </span>
            </label>
          </div>
          <div className="clipboard-hotkey-section">
            <HotkeyRowEditor
              item={{ id: "clipboard", name: hotkeyFeatureName(tool), hotkey: tool.hotkey, kind: tool.hotkeyKind, error: tool.hotkeyError }}
              onNotice={onNotice}
              others={hotkeyTargets}
              setSnapshot={setSnapshot}
            />
          </div>
        </div>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClearHistory} type="button">清空普通历史</button>
          <button className="primary-action" onClick={onClose} type="button">完成</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardTrashDialog({
  closing,
  entries,
  keyboardBlocked,
  page,
  total,
  onClearAll,
  onClose,
  onOpenDetail,
  onPageChange,
  onPurge,
  onRestore,
}: {
  closing: boolean;
  entries: ClipboardEntry[];
  keyboardBlocked: boolean;
  page: number;
  total: number;
  onClearAll: () => void;
  onClose: () => void;
  onOpenDetail: (entry: ClipboardEntry) => void;
  onPageChange: (page: number) => void;
  onPurge: (ids: string[]) => void;
  onRestore: (ids: string[]) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectedEntries = useMemo(() => entries.filter((entry) => selectedIds.has(entry.id)), [entries, selectedIds]);
  const selecting = selectedEntries.length > 0;
  const allSelected = entries.length > 0 && entries.every((entry) => selectedIds.has(entry.id));
  const pageCount = Math.max(1, Math.ceil(total / CLIPBOARD_PAGE_SIZE));

  useEffect(() => {
    setSelectedIds((current) => new Set(entries.filter((entry) => current.has(entry.id)).map((entry) => entry.id)));
  }, [entries]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (keyboardBlocked || event.defaultPrevented || isTextInputTarget(event.target)) {
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") {
        return;
      }
      if (entries.length === 0) {
        return;
      }
      event.preventDefault();
      toggleSelectAll();
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [entries, keyboardBlocked, selectedIds]);

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function restoreSelected() {
    const ids = selectedEntries.map((entry) => entry.id);
    setSelectedIds(new Set());
    onRestore(ids);
  }

  function purgeSelected() {
    const ids = selectedEntries.map((entry) => entry.id);
    setSelectedIds(new Set());
    onPurge(ids);
  }

  function toggleSelectAll() {
    setSelectedIds(allSelected ? new Set() : new Set(entries.map((entry) => entry.id)));
  }

  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section className={`update-dialog clipboard-modal clipboard-trash-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="剪贴板回收站">
        <header className="update-dialog-header">
          <div className="update-dialog-icon danger"><Trash2 size={16} /></div>
          <div>
            <h2>回收站</h2>
            <p>删除记录最长保留 30 天。</p>
          </div>
          <div className="clipboard-trash-header-actions">
            <button className="secondary-action icon-text-action danger-action" disabled={total === 0} onClick={onClearAll} type="button"><Trash2 size={12} />全部清空</button>
            <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
          </div>
        </header>
        <div className="clipboard-modal-body clipboard-trash-list" key={page}>
          {entries.map((entry) => (
            <article className={`clipboard-trash-entry ${selectedIds.has(entry.id) ? "selected" : ""}`} key={entry.id}>
              <label className="clipboard-entry-check" aria-label="选择回收站条目">
                <input checked={selectedIds.has(entry.id)} onChange={() => toggleSelected(entry.id)} type="checkbox" />
              </label>
              <button className="clipboard-trash-main" onClick={() => (selecting ? toggleSelected(entry.id) : onOpenDetail(entry))} type="button">
                <div className="clipboard-entry-title">
                  <strong>{entry.title || entry.text.split(/\s+/).find(Boolean) || "文本条目"}</strong>
                  <span>{sourceLabel(entry.source)}</span>
                </div>
                <p>{entry.text}</p>
              </button>
              <button className="clipboard-trash-restore" title="恢复" onClick={() => onRestore([entry.id])} type="button">
                <RotateCcw size={13} />
              </button>
            </article>
          ))}
          {entries.length === 0 ? <p className="clipboard-empty">回收站为空</p> : null}
        </div>
        <footer className={`update-dialog-actions clipboard-trash-actions ${selecting ? "selecting" : ""}`}>
          <div className="clipboard-trash-bulk-actions">
            {selecting ? (
              <>
              <button className="secondary-action icon-text-action" onClick={toggleSelectAll} type="button"><Check size={12} />{allSelected ? "取消全选" : `全选 [${selectedEntries.length}/${entries.length}]`}</button>
              <button className="secondary-action icon-text-action" onClick={restoreSelected} type="button"><RotateCcw size={12} />恢复选中</button>
              <button className="secondary-action icon-text-action danger" onClick={purgeSelected} type="button"><Trash2 size={12} />彻底删除选中</button>
              </>
            ) : null}
          </div>
          <div className="clipboard-trash-pagination">
            <button aria-label="上一页" disabled={page <= 0} onClick={() => onPageChange(page - 1)} type="button"><ChevronLeft size={13} /></button>
            <span>{page + 1} / {pageCount}</span>
            <button aria-label="下一页" disabled={page >= pageCount - 1} onClick={() => onPageChange(page + 1)} type="button"><ChevronRight size={13} /></button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardTrashClearDialog({
  closing,
  onClose,
  onConfirm,
}: {
  closing: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section aria-label="清空回收站" aria-modal="true" className={`update-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <header className="update-dialog-header">
          <div className="update-dialog-icon danger"><Trash2 size={16} /></div>
          <div>
            <h2>清空回收站</h2>
            <p>将永久删除回收站内全部记录，删除后无法恢复。</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClose} type="button">取消</button>
          <button className="primary-action" onClick={onConfirm} type="button">确认清空</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardManualDialog({
  closing,
  manualText,
  manualTitle,
  onChangeText,
  onChangeTitle,
  onClose,
  onCreate,
}: {
  closing: boolean;
  manualText: string;
  manualTitle: string;
  onChangeText: (value: string) => void;
  onChangeTitle: (value: string) => void;
  onClose: () => void;
  onCreate: () => void;
}) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section className={`update-dialog clipboard-modal ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="新增固定文本">
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><Plus size={16} /></div>
          <div>
            <h2>新增固定文本</h2>
            <p>固定后会显示在剪贴板固定页和快捷弹窗中。</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <div className="clipboard-modal-body">
          <label className="clipboard-modal-field">
            标题，可选
            <input value={manualTitle} onChange={(event) => onChangeTitle(event.target.value)} placeholder="标题，可选" />
          </label>
          <label className="clipboard-modal-field">
            固定文本
            <textarea autoFocus value={manualText} onChange={(event) => onChangeText(event.target.value)} placeholder="输入要固定的文本" />
          </label>
        </div>
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClose} type="button">取消</button>
          <button className="primary-action icon-text-action" onClick={onCreate} type="button"><Plus size={12} />新增</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardEntryCard({
  actionsOpen = false,
  compact = false,
  entry,
  onCopy,
  onDelete,
  onOpenActions,
  onOpenDetail,
  onOpenExtract,
  onPrimary,
  onSelect,
  onTogglePinned,
  registerNode,
  selectMode = false,
  selected = false,
  showDelete = true,
  showPin = true,
}: {
  actionsOpen?: boolean;
  compact?: boolean;
  entry: ClipboardEntry;
  onCopy: () => void;
  onDelete: () => void;
  onOpenActions?: (open: boolean) => void;
  onOpenDetail?: () => void;
  onOpenExtract?: () => void;
  onPrimary?: () => void;
  onSelect?: () => void;
  onTogglePinned: () => void;
  registerNode?: (node: HTMLElement | null) => void;
  selectMode?: boolean;
  selected?: boolean;
  showDelete?: boolean;
  showPin?: boolean;
}) {
  const title = entry.title || entry.text.split(/\s+/).find(Boolean) || "文本条目";
  const canShowWorkspace = !compact && showDelete && Boolean(onOpenActions);
  const dragRef = useRef<{ x: number; y: number; pointerId: number; moved: boolean; dragging: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const [dragOffset, setDragOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const workspaceWidth = 110;
  function handlePointerDown(event: React.PointerEvent) {
    if (!canShowWorkspace || event.button !== 0) {
      return;
    }
    dragRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId, moved: false, dragging: false };
    setDragOffset(actionsOpen ? -workspaceWidth : 0);
  }
  function handlePointerMove(event: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag || !canShowWorkspace) {
      return;
    }
    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    if (!drag.dragging && Math.abs(deltaX) < 5 && Math.abs(deltaY) < 5) {
      return;
    }
    if (!drag.dragging && Math.abs(deltaY) > Math.abs(deltaX)) {
      dragRef.current = null;
      setDragging(false);
      setDragOffset(actionsOpen ? -workspaceWidth : 0);
      return;
    }
    drag.dragging = true;
    if (!event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.setPointerCapture(drag.pointerId);
    }
    setDragging(true);
    drag.moved = Math.abs(deltaX) > 8;
    const base = actionsOpen ? -workspaceWidth : 0;
    setDragOffset(Math.max(-workspaceWidth, Math.min(0, base + deltaX)));
  }
  function handlePointerUp(event: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const delta = event.clientX - drag.x;
    const open = actionsOpen ? delta > 36 ? false : true : delta < -36;
    suppressClickRef.current = drag.moved || drag.dragging;
    dragRef.current = null;
    setDragging(false);
    setDragOffset(open ? -workspaceWidth : 0);
    onOpenActions?.(open);
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 120);
  }
  function handlePointerCancel() {
    dragRef.current = null;
    setDragging(false);
    setDragOffset(actionsOpen ? -workspaceWidth : 0);
  }
  function openDetailFromClick() {
    if (suppressClickRef.current) {
      return;
    }
    if (selectMode && onSelect) {
      onSelect();
      return;
    }
    onPrimary?.() ?? onOpenDetail?.();
  }
  return (
    <article ref={registerNode} className={`clipboard-entry-card ${compact ? "compact" : ""} ${selected ? "selected" : ""} ${actionsOpen ? "actions-open" : ""} ${dragging ? "dragging" : ""}`}>
      <div
        className="clipboard-entry-track"
        onPointerCancel={handlePointerCancel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        style={canShowWorkspace ? { transform: `translateX(${dragging ? dragOffset : actionsOpen ? -workspaceWidth : 0}px)` } : undefined}
      >
        <div className="clipboard-entry-surface">
          {!compact ? (
            <label className="clipboard-entry-check" aria-label="选择条目">
              <input checked={selected} onChange={onSelect} onClick={(event) => event.stopPropagation()} type="checkbox" />
            </label>
          ) : null}
          <button className="clipboard-entry-main" onClick={openDetailFromClick} type="button">
            <div className="clipboard-entry-title">
              {entry.pinnedAt ? <Pin size={12} fill="currentColor" /> : null}
              <strong>{title}</strong>
              <span>{sourceLabel(entry.source)}</span>
            </div>
            <p>{entry.text}</p>
            {!compact ? (
              <div className="clipboard-entry-meta">
                {formatClipboardDate(entry.createdAt)} · 复制 {entry.copyCount} 次 · 使用 {entry.useCount} 次
              </div>
            ) : null}
          </button>
        </div>
        {canShowWorkspace ? (
          <div className="clipboard-entry-workspace">
            <button title="分词" onClick={onOpenExtract} type="button"><Scissors size={14} /></button>
            <button className="danger" title="删除" onClick={onDelete} type="button"><Trash2 size={14} /></button>
          </div>
        ) : null}
      </div>
      <div className="clipboard-entry-actions">
        <button title="复制" onClick={onCopy} type="button"><Copy size={13} /></button>
        {showPin ? <button title={entry.pinnedAt ? "取消固定" : "固定"} onClick={onTogglePinned} type="button"><Pin size={13} fill={entry.pinnedAt ? "currentColor" : "none"} /></button> : null}
        {showDelete && !canShowWorkspace ? <button title="删除" onClick={onDelete} type="button"><Trash2 size={13} /></button> : null}
      </div>
    </article>
  );
}

function ClipboardDetailDialog({ closing, entry, onClose }: { closing: boolean; entry: ClipboardEntry; onClose: () => void }) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section className={`update-dialog clipboard-detail-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="条目详情">
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><Info size={16} /></div>
          <div>
            <h2>条目详情</h2>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <div className="clipboard-detail-body">
          <pre>{entry.text}</pre>
          <details>
            <summary>查看元数据</summary>
            <div className="clipboard-detail-meta">
              <span>来源：{sourceLabel(entry.source)}</span>
              <span>长度：{entry.text.length}</span>
              <span>创建：{formatClipboardDateTime(entry.createdAt)}</span>
              <span>复制：{formatClipboardDateTime(entry.lastCopiedAt)}</span>
              <span>使用：{formatClipboardDateTime(entry.lastUsedAt)}</span>
              <span>固定：{formatClipboardDateTime(entry.pinnedAt)}</span>
              <span>删除：{formatClipboardDateTime(entry.deletedAt)}</span>
              <span>ID：{entry.id.slice(0, 8)}</span>
            </div>
          </details>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function ClipboardExtractDialog({
  closing,
  entry,
  onClose,
  onConfirm,
  onToggle,
  selectedTokens,
  tokens,
}: {
  closing: boolean;
  entry: ClipboardEntry;
  onClose: () => void;
  onConfirm: () => void;
  onToggle: (index: number) => void;
  selectedTokens: number[];
  tokens: ClipboardToken[];
}) {
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section className={`update-dialog clipboard-extract-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="分词提取">
        <header className="update-dialog-header">
          <div className="update-dialog-icon"><Scissors size={16} /></div>
          <div>
            <h2>分词提取</h2>
            <p>{entry.title || "点击片段多选，提取后复制到系统剪贴板。"}</p>
          </div>
          <div className="clipboard-dialog-inline-actions">
            <button className="secondary-action" disabled={selectedTokens.length === 0} onClick={onConfirm} type="button">提取</button>
            <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
          </div>
        </header>
        <div className="clipboard-token-grid">
          {tokens.map((token, index) => (
            <button className={selectedTokens.includes(index) ? "selected" : ""} key={`${token.text}-${index}`} onClick={() => onToggle(index)} type="button">
              {token.text}
            </button>
          ))}
          {tokens.length === 0 ? <p className="clipboard-empty">没有可提取片段</p> : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}

function formatClipboardDate(value: number | null) {
  if (!value) {
    return "-";
  }
  return new Date(value).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatClipboardDateTime(value: number | null) {
  if (!value) {
    return "-";
  }
  return new Date(value).toLocaleString("zh-CN");
}

function buildKeyUsageRangeData(snapshot: KeyUsageSnapshot | null, range: AppUsageRange, trendTarget = "__total") {
  const today = snapshot?.today ?? formatLocalDayKey(new Date());
  const dayKeys: string[] = [];
  const trendKeys = appUsageTrendKeys(range);
  const trend: KeyUsageTrendPoint[] = trendKeys.map((trendKey) => {
    if (range === "day") {
      const keys = filterKeyUsageCounts(snapshot?.hours[today]?.[trendKey.key]);
      return {
        label: trendKey.label,
        axisLabel: trendKey.axisLabel,
        hoverLabel: trendKey.hoverLabel,
        elapsed: trendKey.elapsed ?? true,
        count: trendTarget === "__total" ? sumKeyUsageCounts(keys) : keys[trendTarget] ?? 0,
        topKeys: topKeyUsageRows(keys, 5),
      };
    }
    if (range === "year") {
      const prefix = `${trendKey.key}-`;
      const monthDays = Object.keys(snapshot?.days ?? {}).filter((dayKey) => dayKey.startsWith(prefix));
      dayKeys.push(...monthDays);
      const keys = mergeKeyUsageCounts(monthDays.map((dayKey) => snapshot?.days[dayKey]));
      return {
        label: trendKey.label,
        axisLabel: trendKey.axisLabel,
        hoverLabel: trendKey.hoverLabel,
        elapsed: trendKey.elapsed ?? true,
        count: trendTarget === "__total" ? sumKeyUsageCounts(keys) : keys[trendTarget] ?? 0,
        topKeys: topKeyUsageRows(keys, 5),
      };
    }
    dayKeys.push(trendKey.key);
    const keys = filterKeyUsageCounts(snapshot?.days[trendKey.key]);
    return {
      label: trendKey.label,
      axisLabel: trendKey.axisLabel,
      hoverLabel: trendKey.hoverLabel,
      elapsed: trendKey.elapsed ?? true,
      count: trendTarget === "__total" ? sumKeyUsageCounts(keys) : keys[trendTarget] ?? 0,
      topKeys: topKeyUsageRows(keys, 5),
    };
  });

  if (range === "day") {
    dayKeys.push(today);
  }

  const keyCounts: Record<string, number> = {};
  for (const dayKey of dayKeys) {
    for (const [key, count] of Object.entries(snapshot?.days[dayKey] ?? {})) {
      if (key === "VK_FF") {
        continue;
      }
      keyCounts[key] = (keyCounts[key] ?? 0) + count;
    }
  }
  const keyRows = Object.entries(keyCounts)
    .map(([key, count]) => ({ key, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
  const categories = keyUsageCategoryDefinitions().map(({ category, label }) => ({
    category,
    label,
    count: Object.entries(keyCounts).reduce(
      (sum, [key, count]) => sum + (keyUsageCategory(key) === category ? count : 0),
      0,
    ),
  }));

  return {
    totalCount: Object.values(keyCounts).reduce((sum, count) => sum + count, 0),
    keyboardCount: Object.entries(keyCounts).reduce((sum, [key, count]) => sum + (key.startsWith("Mouse") ? 0 : count), 0),
    mouseCount: Object.entries(keyCounts).reduce((sum, [key, count]) => sum + (key.startsWith("Mouse") ? count : 0), 0),
    uniqueKeyCount: Object.keys(keyCounts).length,
    keyRows,
    maxKeyCount: keyRows[0]?.count ?? 0,
    keyCounts,
    categories,
    trend,
  };
}

function mergeKeyUsageCounts(groups: Array<Record<string, number> | undefined>) {
  const merged: Record<string, number> = {};
  for (const group of groups) for (const [key, count] of Object.entries(group ?? {})) {
    if (key !== "VK_FF") merged[key] = (merged[key] ?? 0) + count;
  }
  return merged;
}

function filterKeyUsageCounts(group: Record<string, number> | undefined) {
  return Object.fromEntries(Object.entries(group ?? {}).filter(([key]) => key !== "VK_FF"));
}

function topKeyUsageRows(keys: Record<string, number>, limit: number) {
  return Object.entries(keys).map(([key, count]) => ({ key, count })).sort((left, right) => right.count - left.count || left.key.localeCompare(right.key)).slice(0, limit);
}

function sumKeyUsageCounts(keys: Record<string, number> | undefined) {
  return Object.values(keys ?? {}).reduce((sum, count) => sum + count, 0);
}

function keyUsageCategoryDefinitions(): Array<{ category: KeyUsageCategory; label: string }> {
  return [
    { category: "character", label: "字符" },
    { category: "modifier", label: "修饰" },
    { category: "navigation", label: "导航" },
    { category: "function", label: "功能" },
    { category: "editing", label: "编辑" },
    { category: "numpad", label: "数字键盘" },
    { category: "mouse", label: "鼠标" },
    { category: "other", label: "其他" },
  ];
}

function keyUsageCategory(key: string): KeyUsageCategory {
  if (key.startsWith("Mouse")) {
    return "mouse";
  }
  if (/^[A-Z0-9]$/.test(key) || ["Space", "Comma", "Period", "Semicolon", "Equal", "Minus", "Slash", "Backquote", "BracketLeft", "Backslash", "BracketRight", "Quote"].includes(key)) {
    return "character";
  }
  if (["Shift", "Ctrl", "Alt", "Win", "CapsLock"].includes(key)) {
    return "modifier";
  }
  if (key.startsWith("Arrow") || ["PageUp", "PageDown", "Home", "End"].includes(key)) {
    return "navigation";
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key) || ["Escape", "PrintScreen", "ScrollLock"].includes(key)) {
    return "function";
  }
  if (["Backspace", "Delete", "Enter", "Tab", "Insert"].includes(key)) {
    return "editing";
  }
  if (key.startsWith("Num")) {
    return "numpad";
  }
  return "other";
}

function keyUsageDisplayName(key: string) {
  return ({
    Escape: "Esc",
    PrintScreen: "PrtSc",
    ScrollLock: "ScrLk",
    Backspace: "Back",
    CapsLock: "Caps",
    PageUp: "PgUp",
    PageDown: "PgDn",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    Backquote: "`",
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Comma: ",",
    Equal: "=",
    Minus: "-",
    Period: ".",
    Quote: "'",
    Semicolon: ";",
    Slash: "/",
    Space: "空格",
    NumLock: "数字键盘 Lock",
    NumDivide: "数字键盘 /",
    NumMultiply: "数字键盘 *",
    NumSubtract: "数字键盘 −",
    NumAdd: "数字键盘 +",
    NumDecimal: "数字键盘 .",
    Num0: "数字键盘 0",
    Num1: "数字键盘 1",
    Num2: "数字键盘 2",
    Num3: "数字键盘 3",
    Num4: "数字键盘 4",
    Num5: "数字键盘 5",
    Num6: "数字键盘 6",
    Num7: "数字键盘 7",
    Num8: "数字键盘 8",
    Num9: "数字键盘 9",
    MouseLeft: "鼠标左键",
    MouseRight: "鼠标右键",
    MouseMiddle: "鼠标中键",
    MouseX1: "鼠标侧键 1",
    MouseX2: "鼠标侧键 2",
  } as Record<string, string>)[key] ?? key;
}

function keyUsagePreviewLabel(key: string) {
  return key.startsWith("Num") ? keyUsageDisplayName(key).replace("数字键盘 ", "") : keyUsageDisplayName(key);
}

function formatKeyCount(count: number) {
  if (count >= 10_000) {
    return `${(count / 10_000).toFixed(count >= 100_000 ? 0 : 1)}万`;
  }
  return Math.round(count).toLocaleString("zh-CN");
}

function niceKeyUsageChartMax(value: number) {
  if (value <= 0) {
    return 10;
  }
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function keyUsageChartTicks(max: number) {
  return [0.25, 0.5, 0.75, 1].map((ratio) => ({
    ratio,
    value: Math.round(max * ratio),
  }));
}

function buildAppUsageRangeData(snapshot: AppUsageSnapshot | null, range: AppUsageRange, trendTarget: string) {
  const aliases = snapshot?.aliases ?? {};
  const days = snapshot?.days ?? {};
  const hours = snapshot?.hours ?? {};
  const disabled = new Set(snapshot?.disabledProcesses ?? []);
  const trendDays = appUsageTrendKeys(range);
  const todayKey = formatLocalDayKey(new Date());
  const includedDays = range === "day"
    ? [todayKey]
    : range === "year"
    ? Object.keys(days).filter((day) => day.startsWith(`${new Date().getFullYear()}-`))
    : trendDays.map((point) => point.key);
  const appTotals = new Map<string, number>();
  let totalSeconds = 0;

  for (const day of includedDays) {
    const apps = filterAppUsageStats(days[day] ?? {}, disabled);
    for (const [processName, seconds] of Object.entries(apps)) {
      totalSeconds += seconds;
      appTotals.set(processName, (appTotals.get(processName) ?? 0) + seconds);
    }
  }

  const monitoredProcesses = new Set<string>();
  for (const apps of Object.values(days)) {
    for (const processName of Object.keys(apps)) {
      if (!disabled.has(processName)) {
        monitoredProcesses.add(processName);
      }
    }
  }
  for (const processName of Object.keys(aliases)) {
    if (!disabled.has(processName)) {
      monitoredProcesses.add(processName);
    }
  }
  const appRows = Array.from(monitoredProcesses)
    .map((processName) => ({
      processName,
      displayName: appUsageDisplayName(processName, aliases),
      seconds: appTotals.get(processName) ?? 0,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.displayName.localeCompare(b.displayName) || a.processName.localeCompare(b.processName));

  const trend = trendDays.map((point) => {
    if (range === "day") {
      const apps = filterAppUsageStats(hours[todayKey]?.[point.key] ?? {}, disabled);
      return appUsageTrendPoint(point.label, apps, aliases, trendTarget, point.axisLabel, point.hoverLabel, point.elapsed);
    }
    if (range === "year") {
      const monthApps = mergeAppUsage(
        Object.entries(days)
          .filter(([day]) => day.startsWith(`${point.key}-`))
          .map(([, apps]) => filterAppUsageStats(apps, disabled)),
      );
      return appUsageTrendPoint(point.label, monthApps, aliases, trendTarget, point.axisLabel, point.hoverLabel, point.elapsed);
    }
    const apps = filterAppUsageStats(days[point.key] ?? {}, disabled);
    return appUsageTrendPoint(point.label, apps, aliases, trendTarget, point.axisLabel, point.hoverLabel, point.elapsed);
  });

  return {
    activeAppCount: appTotals.size,
    appRows,
    maxAppSeconds: Math.max(0, ...appRows.map((row) => row.seconds)),
    totalSeconds,
    trend,
  };
}

function appUsageTrendPoint(
  label: string,
  apps: Record<string, number>,
  aliases: Record<string, string>,
  trendTarget: string,
  axisLabel?: string,
  hoverLabel?: string,
  elapsed = true,
): AppUsageTrendPoint {
  if (trendTarget !== "__total") {
    const seconds = apps[trendTarget] ?? 0;
    return {
      label,
      axisLabel,
      hoverLabel,
      elapsed,
      seconds,
      targeted: true,
      topApps: [],
    };
  }
  return {
    label,
    axisLabel,
    hoverLabel,
    elapsed,
    seconds: sumAppUsageSeconds(apps),
    targeted: false,
    topApps: topAppUsageRows(apps, aliases, 5),
  };
}

function filterAppUsageStats(apps: Record<string, number>, disabled: Set<string>) {
  if (disabled.size === 0) {
    return apps;
  }
  const filtered: Record<string, number> = {};
  for (const [processName, seconds] of Object.entries(apps)) {
    if (!disabled.has(processName)) {
      filtered[processName] = seconds;
    }
  }
  return filtered;
}

function buildAppUsageProcessRows(snapshot: AppUsageSnapshot | null): AppUsageProcessRow[] {
  if (!snapshot) {
    return [];
  }
  const disabled = new Set(snapshot.disabledProcesses ?? []);
  const totals = new Map<string, number>();
  for (const apps of Object.values(snapshot.days ?? {})) {
    for (const [processName, seconds] of Object.entries(apps)) {
      totals.set(processName, (totals.get(processName) ?? 0) + seconds);
    }
  }
  for (const processName of Object.keys(snapshot.aliases ?? {})) {
    totals.set(processName, totals.get(processName) ?? 0);
  }
  for (const processName of disabled) {
    totals.set(processName, totals.get(processName) ?? 0);
  }
  return Array.from(totals.entries())
    .map(([processName, seconds]) => {
      const alias = snapshot.aliases[processName]?.trim() ?? "";
      return {
        processName,
        displayName: alias || processName,
        alias,
        monitored: !disabled.has(processName),
        seconds,
      };
    })
    .sort((a, b) => b.seconds - a.seconds || a.displayName.localeCompare(b.displayName) || a.processName.localeCompare(b.processName));
}

function filterAppUsageProcessRows(rows: AppUsageProcessRow[], filter: AppUsageProcessFilter) {
  if (filter === "mapped") {
    return rows.filter((row) => row.alias.length > 0);
  }
  if (filter === "unmapped") {
    return rows.filter((row) => row.alias.length === 0);
  }
  if (filter === "monitored") {
    return rows.filter((row) => row.monitored);
  }
  if (filter === "ignored") {
    return rows.filter((row) => !row.monitored);
  }
  return rows;
}

function appUsageProcessFilterLabel(filter: AppUsageProcessFilter) {
  return ({
    all: "全部",
    mapped: "已配置映射",
    unmapped: "未配置映射",
    monitored: "监测",
    ignored: "忽略",
  } as Record<AppUsageProcessFilter, string>)[filter];
}

function mergeAppUsage(appRecords: Array<Record<string, number>>) {
  const merged: Record<string, number> = {};
  for (const apps of appRecords) {
    for (const [processName, seconds] of Object.entries(apps)) {
      merged[processName] = (merged[processName] ?? 0) + seconds;
    }
  }
  return merged;
}

function topAppUsageRows(apps: Record<string, number>, aliases: Record<string, string>, limit: number) {
  return Object.entries(apps)
    .map(([processName, seconds]) => ({
      displayName: appUsageDisplayName(processName, aliases),
      processName,
      seconds,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.processName.localeCompare(b.processName))
    .slice(0, limit)
    .map(({ displayName, seconds }) => ({ displayName, seconds }));
}

function appUsageTrendKeys(range: AppUsageRange): AppUsageTrendKey[] {
  const today = new Date();
  if (range === "day") {
    const currentHour = today.getHours();
    return Array.from({ length: 24 }, (_, index) => ({
      key: String(index).padStart(2, "0"),
      label: `${index}时`,
      hoverLabel: `${index}时-${index + 1}时`,
      axisLabel: index % 6 === 0 ? `${index}时` : "",
      elapsed: index <= currentHour,
    }));
  }
  if (range === "week") {
    const start = new Date(today);
    const day = start.getDay() || 7;
    start.setDate(start.getDate() - day + 1);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return {
        key: formatLocalDayKey(date),
        label: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][index],
        elapsed: date.getTime() <= today.getTime(),
      };
    });
  }
  if (range === "month") {
    const year = today.getFullYear();
    const month = today.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return Array.from({ length: daysInMonth }, (_, index) => {
      const date = new Date(year, month, index + 1);
      return {
        key: formatLocalDayKey(date),
        label: String(index + 1).padStart(2, "0"),
        elapsed: date.getTime() <= today.getTime(),
      };
    });
  }
  const year = today.getFullYear();
  return Array.from({ length: 12 }, (_, index) => ({
    key: `${year}-${String(index + 1).padStart(2, "0")}`,
    label: `${index + 1}月`,
    elapsed: index <= today.getMonth(),
  }));
}

function sumAppUsageSeconds(apps: Record<string, number> | undefined) {
  return Object.values(apps ?? {}).reduce((sum, seconds) => sum + seconds, 0);
}

function appUsageDisplayName(processName: string, aliases: Record<string, string>) {
  const alias = aliases[processName]?.trim();
  return alias || processName;
}

function formatLocalDayKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatUsageDuration(seconds: number) {
  const totalSeconds = Math.max(0, Math.round(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const restSeconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}小时${minutes}分`;
  }
  if (minutes > 0) {
    return `${minutes}分${restSeconds}秒`;
  }
  return `${restSeconds}秒`;
}

function formatCompactUsageDuration(seconds: number) {
  if (seconds < 60) {
    return `${Math.max(0, Math.round(seconds))}秒`;
  }
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? `${hours}小时${minutes}分` : `${hours}小时`;
  }
  return `${totalMinutes}分`;
}

function formatShortMinutes(seconds: number) {
  return `${Math.round(seconds / 60)}分`;
}

function niceAppUsageChartMax(seconds: number) {
  if (seconds <= 0) {
    return 60;
  }
  const padded = seconds * 1.08;
  const magnitude = 10 ** Math.floor(Math.log10(padded));
  const normalized = padded / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function appUsageChartTicks(maxSeconds: number) {
  const mid = maxSeconds / 2;
  return [
    { value: maxSeconds, ratio: 1, label: formatCompactUsageDuration(maxSeconds) },
    { value: mid, ratio: 0.5, label: formatCompactUsageDuration(mid) },
  ];
}

function rangeLabel(range: AppUsageRange) {
  return ({ day: "今日", week: "本周", month: "本月", year: "本年" } as Record<AppUsageRange, string>)[range];
}

function formatAppUsageRangeSubtitle(range: AppUsageRange) {
  const today = new Date();
  if (range === "day") {
    return today.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
  }
  if (range === "week") {
    const start = new Date(today);
    const day = start.getDay() || 7;
    start.setDate(start.getDate() - day + 1);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const startText = start.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
    const endText = end.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
    return `${startText} - ${endText}`;
  }
  if (range === "month") {
    return today.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit" });
  }
  return `${today.getFullYear()}年`;
}

function formatStorageSize(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

function sourceLabel(source: string) {
  if (source === "manual") {
    return "手动";
  }
  if (source === "derived") {
    return "分词提取";
  }
  return "复制";
}

type ClipboardToken = { text: string; start: number; end: number };
type WordSegment = { segment: string; isWordLike?: boolean };
type WordSegmenterLike = { segment(input: string): Iterable<WordSegment> };
type WordSegmenterCtor = new (locale: string, options: { granularity: "word" }) => WordSegmenterLike;

function extractClipboardTokens(text: string): ClipboardToken[] {
  const segmenterCtor = (Intl as unknown as { Segmenter?: WordSegmenterCtor }).Segmenter;
  const segmenter = segmenterCtor ? new segmenterCtor("zh-CN", { granularity: "word" }) : null;
  const tokens: ClipboardToken[] = [];
  const pattern =
    /https?:\/\/[^\s"'<>]+|[a-zA-Z]:\\[^\s]+|\\\\[^\s]+|[\w.-]+@[\w.-]+\.[A-Za-z]{2,}|[\w.-]+\.[A-Za-z]{2,}(?:\/[^\s]*)?|--?[A-Za-z][\w-]*|v?\d+(?:\.\d+)+|[\u3400-\u9fff]+|[A-Za-z0-9_./\\:-]+/g;
  for (const match of text.matchAll(pattern)) {
    const value = match[0];
    const base = match.index ?? 0;
    if (segmenter && /^[\u3400-\u9fff]+$/.test(value)) {
      let offset = 0;
      for (const item of segmenter.segment(value)) {
        if (item.isWordLike !== false && /[\p{L}\p{N}]/u.test(item.segment)) {
          tokens.push({
            text: item.segment,
            start: base + offset,
            end: base + offset + item.segment.length,
          });
        }
        offset += item.segment.length;
      }
    } else if (/[\p{L}\p{N}]/u.test(value)) {
      tokens.push({ text: value, start: base, end: base + value.length });
    }
    if (tokens.length >= 1200) {
      break;
    }
  }
  return tokens.slice(0, 1200);
}

function normalizeHotkeyDraft(value: string) {
  return value.split("+").map((part) => part.trim().toUpperCase()).filter(Boolean).join("+");
}

const HOTKEY_MODIFIER_LABELS: Record<string, string> = {
  CTRL: "Ctrl",
  CONTROL: "Ctrl",
  ALT: "Alt",
  SHIFT: "Shift",
  WIN: "Win",
  WINDOWS: "Win",
  META: "Win",
  SUPER: "Win",
  CMD: "Win",
  COMMAND: "Win",
};

const HOTKEY_KEY_LABELS: Record<string, string> = {
  SPACE: "Space",
  SPACEBAR: "Space",
  TAB: "Tab",
  ENTER: "Enter",
  RETURN: "Enter",
  ESC: "Esc",
  ESCAPE: "Esc",
  BACKSPACE: "Backspace",
  DELETE: "Delete",
  DEL: "Delete",
  INSERT: "Insert",
  INS: "Insert",
  HOME: "Home",
  END: "End",
  PAGEUP: "PageUp",
  PGUP: "PageUp",
  PAGEDOWN: "PageDown",
  PGDN: "PageDown",
  UP: "Up",
  ARROWUP: "Up",
  DOWN: "Down",
  ARROWDOWN: "Down",
  LEFT: "Left",
  ARROWLEFT: "Left",
  RIGHT: "Right",
  ARROWRIGHT: "Right",
  CAPSLOCK: "CapsLock",
  NUMLOCK: "NumLock",
  SCROLLLOCK: "ScrollLock",
  PRINTSCREEN: "PrintScreen",
  PAUSE: "Pause",
  // 键鼠监听型快捷键的规范化单键标识：符号与鼠标侧键显示成用户认识的写法。
  SLASH: "/",
  PERIOD: ".",
  COMMA: ",",
  SEMICOLON: ";",
  QUOTE: "'",
  BRACKETLEFT: "[",
  BRACKETRIGHT: "]",
  EQUAL: "=",
  MINUS: "-",
  BACKQUOTE: "`",
  BACKSLASH: "\\",
  MOUSE4: "鼠标侧键1",
  MOUSE5: "鼠标侧键2",
};

// 修饰键外显顺序固定为 Win → Ctrl → Alt → Shift → 主键。
const HOTKEY_MODIFIER_ORDER = ["WIN", "CTRL", "ALT", "SHIFT"] as const;

function hotkeyModifierId(part: string): (typeof HOTKEY_MODIFIER_ORDER)[number] | null {
  switch (part) {
    case "WIN":
    case "WINDOWS":
    case "META":
    case "SUPER":
    case "CMD":
    case "COMMAND":
      return "WIN";
    case "CTRL":
    case "CONTROL":
      return "CTRL";
    case "ALT":
      return "ALT";
    case "SHIFT":
      return "SHIFT";
    default:
      return null;
  }
}

// 存储写法（`CTRL+SUPER+/`）→ 外显文案（`Win+Ctrl+/`）：只改写法与顺序，不改存储与判重。
function formatHotkeyForDisplay(value: string) {
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const raw of value.split("+")) {
    const part = raw.trim();
    if (!part) {
      continue;
    }
    const upper = part.toUpperCase();
    const modifier = hotkeyModifierId(upper);
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    keys.push(HOTKEY_KEY_LABELS[upper] ?? upper);
  }
  const ordered = HOTKEY_MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)).map(
    (modifier) => HOTKEY_MODIFIER_LABELS[modifier],
  );
  return [...ordered, ...keys].join("+");
}

/// 键鼠监听的按键别名 → 规范化单键标识（与后端 `hotkey_listener::listen_key_token` 同口径）。
/// 注意：规范化标识本身也必须是合法输入——`KeyboardEvent.key` 大写后就是 `SPACE` / `TAB` /
/// `ENTER` / `ARROWUP` 这些名字，只登记别名会让这些键在录制时被当成「不支持」。
const LISTEN_KEY_TOKENS: Record<string, string> = {
  // 规范化标识（自映射）
  ARROWUP: "ARROWUP",
  ARROWDOWN: "ARROWDOWN",
  ARROWLEFT: "ARROWLEFT",
  ARROWRIGHT: "ARROWRIGHT",
  PAGEUP: "PAGEUP",
  PAGEDOWN: "PAGEDOWN",
  TAB: "TAB",
  SPACE: "SPACE",
  ENTER: "ENTER",
  ESCAPE: "ESCAPE",
  BACKSPACE: "BACKSPACE",
  INSERT: "INSERT",
  DELETE: "DELETE",
  HOME: "HOME",
  END: "END",
  CAPSLOCK: "CAPSLOCK",
  NUMLOCK: "NUMLOCK",
  SCROLLLOCK: "SCROLLLOCK",
  PRINTSCREEN: "PRINTSCREEN",
  PAUSE: "PAUSE",
  MOUSE4: "MOUSE4",
  MOUSE5: "MOUSE5",
  // 别名 → 规范化标识
  UP: "ARROWUP",
  DOWN: "ARROWDOWN",
  LEFT: "ARROWLEFT",
  RIGHT: "ARROWRIGHT",
  PGUP: "PAGEUP",
  PGDN: "PAGEDOWN",
  ESC: "ESCAPE",
  RETURN: "ENTER",
  DEL: "DELETE",
  INS: "INSERT",
  SPACEBAR: "SPACE",
  "/": "SLASH",
  ".": "PERIOD",
  ",": "COMMA",
  ";": "SEMICOLON",
  "'": "QUOTE",
  "[": "BRACKETLEFT",
  "]": "BRACKETRIGHT",
  "=": "EQUAL",
  "-": "MINUS",
  "`": "BACKQUOTE",
  "\\": "BACKSLASH",
};

/// 把录制到的单键收敛成监听用的规范化标识；不支持则返回空串。
function canonicalListenKeyToken(value: string) {
  const upper = value.trim().toUpperCase();
  if (!upper) {
    return "";
  }
  const named = LISTEN_KEY_TOKENS[upper];
  if (named) {
    return named;
  }
  if (isFunctionKeyToken(upper)) {
    return upper;
  }
  return /^[A-Z0-9]$/.test(upper) ? upper : "";
}

function validateListenKeyDraft(value: string) {
  if (!canonicalListenKeyToken(value)) {
    return "键鼠监听只支持单个按键或鼠标侧键";
  }
  return null;
}

function validateHotkeyDraft(value: string) {
  const parts = value.split("+").map((part) => part.trim().toUpperCase()).filter(Boolean);
  if (parts.length === 1) {
    // 全局热键允许单个功能键（RegisterHotKey 可以单独注册 F1–F24）。
    return isFunctionKeyToken(parts[0]) ? null : "全局热键需要「修饰键 + 按键」，或单个功能键（F1–F24）";
  }
  if (parts.length < 2) {
    return "快捷键必须包含修饰键和一个按键";
  }
  const keyCount = parts.filter((part) => !HOTKEY_MODIFIERS.has(part)).length;
  if (!HOTKEY_MODIFIERS.has(parts[0])) {
    return "首个按键必须是 Ctrl/Alt/Shift/Win";
  }
  if (HOTKEY_MODIFIERS.has(parts[parts.length - 1])) {
    return "末尾必须是普通按键";
  }
  if (keyCount !== 1) {
    return "只能包含一个普通按键";
  }
  return null;
}

function normalizeKeyboardKey(key: string) {
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) {
    return "";
  }
  if (key === " ") {
    return "SPACE";
  }
  if (key.length === 1) {
    return key.toUpperCase();
  }
  return key.toUpperCase();
}

function HotkeyNoticeDialog({ closing, notice, onClose }: { closing: boolean; notice: HotkeyNotice; onClose: () => void }) {
  const isSuccess = notice.phase === "success";
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section aria-label="快捷键提示" aria-modal="true" className={`update-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <header className="update-dialog-header">
          <div className={`update-dialog-icon ${isSuccess ? "" : "danger"}`}>
            {isSuccess ? <Check size={16} /> : <Info size={16} />}
          </div>
          <div>
            <h2>{notice.title}</h2>
            <HotkeyNoticeMessage notice={notice} />
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        <footer className="update-dialog-actions">
          <button className="primary-action" onClick={onClose} type="button">知道了</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function HotkeyNoticeMessage({ notice }: { notice: HotkeyNotice }) {
  if (notice.detail?.kind === "conflict" && notice.detail.hotkey && notice.detail.toolName) {
    return (
      <p>
        快捷键 {notice.detail.hotkey} 已被 <span className="dialog-danger-text">{notice.detail.toolName}</span> 使用。
      </p>
    );
  }
  return <p className={notice.detail?.kind === "plain-error" ? "dialog-danger-text" : ""}>{notice.message}</p>;
}

function AboutSettingsPanel({
  coldStartupMs,
  settings,
  updateChecker,
  updateSettings,
}: {
  coldStartupMs: number;
  settings: AppSettings;
  updateChecker: ReturnType<typeof useUpdateChecker>;
  updateSettings: (patch: SettingsPatch) => Promise<void>;
}) {
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  async function copyEmail(email: string) {
    await navigator.clipboard.writeText(email);
    setCopiedEmail(email);
    window.setTimeout(() => setCopiedEmail(null), 1200);
  }

  return (
    <div className="settings-section page-enter about-section">
      <section className="about-block">
        <h2>{APP_NAME}</h2>
        <p>{APP_SUBTITLE}</p>
      </section>
      <InfoBlock label="作者">
        <span>THE2580</span>
      </InfoBlock>
      <InfoBlock label="GitHub">
        <button className="about-link" onClick={() => void openUrl(GITHUB_URL)} type="button">
          github.com/{GITHUB_REPO}
        </button>
      </InfoBlock>
      <InfoBlock label="邮箱">
        <div className="email-list">
          {AUTHOR_EMAILS.map((email) => (
            <div className="email-line" key={email}>
              <button className="about-link" onClick={() => void openUrl(`mailto:${email}`)} type="button">{email}</button>
              <button className="icon-action compact" aria-label={`复制 ${email}`} onClick={() => void copyEmail(email)} type="button">
                {copiedEmail === email ? <Check size={12} /> : <Copy size={12} />}
              </button>
            </div>
          ))}
        </div>
      </InfoBlock>
      <InfoBlock label="版本">
        <span>{APP_VERSION}</span>
      </InfoBlock>
      <ToggleRow
        checked={settings.autoCheckUpdates}
        description="软件启动时自动检查更新"
        label="自动检查更新"
        onChange={(value) => updateSettings({ autoCheckUpdates: value })}
      />
      {settings.autoCheckUpdates ? (
        <div className="update-card">
          <ToggleRow
            checked={settings.showUpdateNotification}
            description="自动检查发现新版本时弹出提示"
            label="新版本提示弹窗"
            onChange={(value) => updateSettings({ showUpdateNotification: value })}
          />
        </div>
      ) : null}
      <div className="update-card update-status-card">
        <div>
          <h2>软件更新</h2>
          <p>{updateChecker.updateStatus}</p>
          <p>冷启动基线：{coldStartupMs} ms</p>
        </div>
        <button className="secondary-action icon-text-action" disabled={updateChecker.checkingUpdates} onClick={() => void updateChecker.checkUpdates()} type="button">
          <RefreshCw className={updateChecker.checkingUpdates ? "spin-icon" : ""} size={13} />
          {updateChecker.checkingUpdates ? "检查中" : "检查更新"}
        </button>
      </div>
    </div>
  );
}

function UpdateNoticeDialog({
  closing,
  notice,
  onClose,
  onOpenDownload,
  onOpenRelease,
  onRetry,
}: {
  closing: boolean;
  notice: UpdateNotice;
  onClose: () => void;
  onOpenDownload: () => void;
  onOpenRelease: () => void;
  onRetry: () => void;
}) {
  const isAvailable = notice.phase === "available";
  const isLatest = notice.phase === "up-to-date";
  return createPortal(
    <div className={`dialog-backdrop ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <section aria-label="软件更新提示" aria-modal="true" className={`update-dialog ${closing ? "closing" : ""}`} onMouseDown={(event) => event.stopPropagation()} role="dialog">
        <header className="update-dialog-header">
          <div className="update-dialog-icon">
            {isAvailable ? <Info size={16} /> : isLatest ? <Check size={16} /> : <RefreshCw size={16} />}
          </div>
          <div>
            <h2>{notice.title}</h2>
            <p>{notice.message}</p>
          </div>
          <button aria-label="关闭" className="dialog-close-button" onClick={onClose} type="button"><X size={13} /></button>
        </header>
        {isAvailable ? (
          <div className="update-dialog-body">
            <p>更新日志</p>
            <div>{notice.releaseNotes}</div>
          </div>
        ) : null}
        <footer className="update-dialog-actions">
          <button className="secondary-action" onClick={onClose} type="button">{isAvailable ? "稍后处理" : "知道了"}</button>
          {isAvailable ? <button className="secondary-action" onClick={onOpenRelease} type="button">查看 Release</button> : null}
          {isAvailable ? <button className="primary-action" onClick={onOpenDownload} type="button">前往更新</button> : null}
          {notice.phase === "error" ? <button className="primary-action" onClick={onRetry} type="button">重新检查</button> : null}
        </footer>
      </section>
    </div>,
    document.body,
  );
}

function InfoBlock({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <section className="about-block">
      <p>{label}</p>
      <div className="about-value">{children}</div>
    </section>
  );
}

async function fetchLatestReleaseInfo(currentVersion: string): Promise<LatestReleaseInfo | null> {
  const packageResponse = await fetch(`${GITHUB_RAW_PACKAGE_URL}?t=${Date.now()}`, {
    cache: "no-store",
    headers: { Accept: "application/json, text/plain;q=0.9" },
  });
  if (packageResponse.status === 404) {
    return null;
  }
  if (!packageResponse.ok) {
    throw new Error(`GitHub Raw 返回 ${packageResponse.status}`);
  }

  const remotePackage = await packageResponse.json() as { version?: string };
  const version = remotePackage.version?.trim();
  if (!version) {
    throw new Error("远端版本信息缺失");
  }

  const tag = version.startsWith("v") ? version : `v${version}`;
  const fallbackInfo: LatestReleaseInfo = {
    tag,
    releaseUrl: `${GITHUB_URL}/releases/tag/${tag}`,
    downloadUrl: `${GITHUB_URL}/releases/download/${tag}/LightweightToolset_${version.replace(/^v/i, "")}_x64-setup.exe`,
  };

  if (!isRemoteVersionNewer(tag, currentVersion)) {
    return fallbackInfo;
  }

  try {
    const releaseResponse = await fetch(GITHUB_API_LATEST_RELEASE_URL, {
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!releaseResponse.ok) {
      return fallbackInfo;
    }
    const release = await releaseResponse.json() as {
      assets?: Array<{ browser_download_url?: string; name?: string }>;
      body?: string;
      html_url?: string;
      tag_name?: string;
    };
    const apiTag = release.tag_name?.trim() || tag;
    const apiVersion = apiTag.replace(/^v/i, "");
    const asset = release.assets?.find((item) => item.name?.toLowerCase().endsWith(".exe")) ?? release.assets?.[0];
    return {
      tag: apiTag,
      releaseNotes: release.body,
      releaseUrl: release.html_url ?? `${GITHUB_URL}/releases/tag/${apiTag}`,
      downloadUrl: asset?.browser_download_url ?? `${GITHUB_URL}/releases/download/${apiTag}/LightweightToolset_${apiVersion}_x64-setup.exe`,
    };
  } catch {
    return fallbackInfo;
  }
}

function isRemoteVersionNewer(tag: string, current: string) {
  const remote = tag.replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const local = current.replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(remote.length, local.length); index += 1) {
    const diff = (remote[index] ?? 0) - (local[index] ?? 0);
    if (diff !== 0) {
      return diff > 0;
    }
  }
  return false;
}

function ToggleRow({ checked, description, disabled = false, label, onChange }: { checked: boolean; description: string; disabled?: boolean; label: string; onChange: (value: boolean) => void }) {
  return (
    <div className={`settings-row${disabled ? " is-locked" : ""}`}>
      <div>
        <h2>{label}</h2>
        <p>{description}</p>
      </div>
      <button
        aria-disabled={disabled}
        className={`switch ${checked ? "on" : ""}${disabled ? " locked" : ""}`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        type="button"
      >
        <span />
      </button>
    </div>
  );
}

export default App;
