// Utilities: Pomodoro, Stopwatch, Todos, Quick Notes, World Clocks,
// Quick Folders, Clock. (Weather lives in WeatherWidget.tsx.)

import {
  Check,
  Download,
  History,
  Image,
  ListTodo,
  Pause,
  Play,
  Plus,
  RotateCcw,
  StickyNote,
  Timer,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, WidgetCard } from "../components/ui";
import { bus } from "../engine/EventBus";
import { useI18n, type TranslationKey } from "../i18n";
import { clamp, formatClock, formatDateTime, formatFullDate, formatMediumDate, formatNumericDate, formatTime, formatTimeSeconds } from "../lib/format";
import { errorMessage, ipc } from "../lib/ipc";
import { useLocalState, useNow, useSettings } from "../lib/hooks";
import type { Todo, WidgetProps } from "../types/orbit";

// ---------------------------------------------------------------- Pomodoro

interface PomodoroState {
  phase: "focus" | "break";
  round: number;
  running: boolean;
  endsAt: number | null;
  remainingMs: number;
}

export function PomodoroWidget({ span, instance, preview }: WidgetProps) {
  const settings = useSettings();
  const { t } = useI18n();
  const focusMs = (settings?.pomodoroFocusMinutes ?? 25) * 60_000;
  const breakMs = (settings?.pomodoroBreakMinutes ?? 5) * 60_000;
  const [state, setState] = useLocalState<PomodoroState>(`orbit.pomodoro.${instance.instanceId}`, {
    phase: "focus",
    round: 1,
    running: false,
    endsAt: null,
    remainingMs: focusMs,
  });
  // Frozen while stopped (nothing moves); essential while running: the deadline must be noticed even behind a fullscreen app.
  const now = useNow(state.running ? 250 : 0, true);
  const remaining = state.running && state.endsAt ? Math.max(0, state.endsAt - now) : state.remainingMs;

  useEffect(() => {
    if (!state.running || !state.endsAt || now < state.endsAt || preview) return;
    const finishedFocus = state.phase === "focus";
    const nextPhase = finishedFocus ? "break" : "focus";
    const nextRound = finishedFocus ? state.round : state.round >= 4 ? 1 : state.round + 1;
    const duration = nextPhase === "focus" ? focusMs : breakMs;
    setState({ phase: nextPhase, round: nextRound, running: false, endsAt: null, remainingMs: duration });
    bus.emit("pomodoro:phase", { phase: nextPhase, round: nextRound });
    void ipc.pushToast({
      id: `pomodoro-${Date.now()}`,
      kind: "system",
      title: finishedFocus ? t("pomodoro.focusDone", { round: state.round }) : t("pomodoro.breakDone"),
      subtitle: finishedFocus ? t("pomodoro.takeBreak", { minutes: settings?.pomodoroBreakMinutes ?? 5 }) : t("pomodoro.ready", { round: nextRound }),
    });
  }, [now, state, focusMs, breakMs, setState, settings, preview, t]);

  const toggle = () => {
    if (preview) return;
    if (state.running) setState({ ...state, running: false, endsAt: null, remainingMs: remaining });
    else setState({ ...state, running: true, endsAt: Date.now() + state.remainingMs });
  };
  const reset = () => !preview && setState({ phase: "focus", round: 1, running: false, endsAt: null, remainingMs: focusMs });

  const total = state.phase === "focus" ? focusMs : breakMs;
  // Clamped: shortening the focus length in Settings mid-round left remaining > total (a negative, ignored width).
  const progress = clamp(1 - remaining / total, 0, 1);
  const color = state.phase === "focus" ? "var(--lb-red)" : "var(--lb-green)";

  return (
    <WidgetCard span={span}>
      <div className="flex w-full items-center gap-2">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
            {state.phase === "focus" ? t("pomodoro.focus", { round: state.round }) : t("pomodoro.break")}
          </div>
          <div className="font-semibold tabular-nums" style={{ fontSize: "var(--lb-large)", color: state.running ? color : undefined }}>
            {formatClock(remaining / 1000)}
          </div>
          {span !== "1x1" && (
            <div className="h-[2px] w-full rounded-full" style={{ background: "var(--lb-track)" }}>
              <div className="h-full rounded-full" style={{ width: `${progress * 100}%`, background: color }} />
            </div>
          )}
        </div>
        <button className="lb-icon-btn h-6 w-6 shrink-0" style={{ background: color, color: "#fff" }} onClick={toggle} aria-label={state.running ? t("common.pause") : t("common.start")}>
          {state.running ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" className="translate-x-[1px]" />}
        </button>
        {span !== "1x1" && (
          <button className="lb-icon-btn h-6 w-6 shrink-0" onClick={reset} aria-label={t("common.reset")}>
            <RotateCcw size={12} />
          </button>
        )}
      </div>
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- Stopwatch

export function StopwatchWidget({ span, instance, preview }: WidgetProps) {
  const { t } = useI18n();
  const [state, setState] = useLocalState(`orbit.stopwatch.${instance.instanceId}`, {
    running: false,
    startedAt: 0,
    accumulatedMs: 0,
  });
  const now = useNow(state.running ? 100 : 0);
  const elapsed = state.accumulatedMs + (state.running ? now - state.startedAt : 0);
  const toggle = () => {
    if (preview) return;
    if (state.running) setState({ running: false, startedAt: 0, accumulatedMs: elapsed });
    else setState({ ...state, running: true, startedAt: Date.now() });
  };
  const tenths = Math.floor((elapsed % 1000) / 100);
  return (
    <WidgetCard span={span}>
      <div className="flex w-full items-center gap-1.5">
        <div className="min-w-0 flex-1 font-semibold tabular-nums" style={{ fontSize: "var(--lb-large)" }}>
          {formatClock(elapsed / 1000)}
          <span className="lb-muted" style={{ fontSize: "var(--lb-small)" }}>
            .{tenths}
          </span>
        </div>
        <button className="lb-icon-btn h-6 w-6 shrink-0" style={{ background: "var(--lb-accent)", color: "#fff" }} onClick={toggle} aria-label={state.running ? t("common.pause") : t("common.start")}>
          {state.running ? <Pause size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" className="translate-x-[1px]" />}
        </button>
        {(span !== "1x1" || (!state.running && elapsed > 0)) && (
          <button className="lb-icon-btn h-6 w-6 shrink-0" onClick={() => !preview && setState({ running: false, startedAt: 0, accumulatedMs: 0 })} aria-label={t("common.reset")}>
            <RotateCcw size={11} />
          </button>
        )}
      </div>
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- Todos

const SAMPLE_TODO_KEYS: TranslationKey[] = ["todos.sample1", "todos.sample2", "todos.sample3"];
const SAMPLE_TODOS: Todo[] = [
  { id: 1, listId: "", text: "Ship Orbit", done: false, position: 0, createdAt: 0 },
  { id: 2, listId: "", text: "Reply to design feedback", done: false, position: 1, createdAt: 0 },
  { id: 3, listId: "", text: "Book flights", done: true, position: 2, createdAt: 0 },
];

export function TodosWidget({ span, instance, preview }: WidgetProps) {
  const { t } = useI18n();
  const list = instance.instanceId;
  const [todos, setTodos] = useState<Todo[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (preview) return;
    ipc.listTodos(list).then(setTodos).catch((e) => setError(errorMessage(e)));
  }, [list, preview]);

  const run = (p: Promise<Todo[]>) =>
    p
      .then((next) => {
        setTodos(next);
        setError(null);
      })
      .catch((e) => setError(errorMessage(e)));
  const shown = preview ? SAMPLE_TODOS.map((todo, i) => ({ ...todo, text: t(SAMPLE_TODO_KEYS[i]) })) : todos;
  const pending = shown.filter((todo) => !todo.done);
  const first = pending[0];

  return (
    <>
      <WidgetCard span={span} cardRef={ref} onClick={() => !preview && setOpen((o) => !o)}>
        <div className="flex w-full min-w-0 items-center gap-2">
          <ListTodo size={17} className="shrink-0" style={{ color: "var(--lb-accent)" }} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-semibold">{pending.length === 0 ? t("todos.allDone") : t("todos.count", { count: pending.length })}</div>
            {span !== "1x1" && first && (
              <button
                className="flex max-w-full items-center gap-1 border-none bg-transparent p-0 text-start lb-muted"
                style={{ fontSize: "var(--lb-small)" }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!preview) void run(ipc.setTodoDone(list, first.id, true));
                }}
                title={t("todos.markDone")}
              >
                <span className="inline-block h-[9px] w-[9px] shrink-0 rounded-full border" style={{ borderColor: "var(--lb-muted)" }} />
                <span className="truncate">{first.text}</span>
              </button>
            )}
          </div>
        </div>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={300}>
        <form
          className="mb-2 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            void run(ipc.addTodo(list, draft));
            setDraft("");
          }}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("todos.placeholder")}
            className="lb-focus min-w-0 flex-1 rounded-lg border-none px-2 py-1.5 outline-none"
            style={{ background: "var(--lb-card)" }}
          />
          <button type="submit" className="lb-icon-btn h-8 w-8 shrink-0" style={{ background: "var(--lb-accent)", color: "#fff" }} aria-label={t("common.add")}>
            <Plus size={14} />
          </button>
        </form>
        {error && <div className="mb-1 text-[11px]" style={{ color: "var(--lb-red)" }}>{error}</div>}
        <div className="lb-thin-scroll flex max-h-[280px] flex-col gap-0.5 overflow-y-auto">
          {todos.length === 0 && <div className="py-2 lb-muted">{t("todos.empty")}</div>}
          {todos.map((todo) => (
            <div key={todo.id} className="group flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-[var(--lb-card)]">
              <button
                className="flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full border p-0"
                style={{ borderColor: todo.done ? "var(--lb-accent)" : "var(--lb-muted)", background: todo.done ? "var(--lb-accent)" : "transparent" }}
                onClick={() => void run(ipc.setTodoDone(list, todo.id, !todo.done))}
                aria-label={todo.done ? t("todos.markNotDone") : t("todos.markDone")}
              >
                {todo.done && <Check size={10} color="#fff" strokeWidth={3} />}
              </button>
              <span className={`min-w-0 flex-1 truncate ${todo.done ? "line-through lb-faint" : ""}`}>{todo.text}</span>
              <button className="lb-icon-btn h-5 w-5 shrink-0 opacity-0 group-hover:opacity-100" onClick={() => void run(ipc.deleteTodo(list, todo.id))} aria-label={t("common.delete")}>
                <X size={11} />
              </button>
            </div>
          ))}
        </div>
        {todos.some((todo) => todo.done) && (
          <button className="mt-2 flex items-center gap-1 border-none bg-transparent p-0 lb-muted" style={{ fontSize: "var(--lb-small)" }} onClick={() => void run(ipc.clearDoneTodos(list))}>
            <Trash2 size={10} /> {t("todos.clear")}
          </button>
        )}
      </Popover>
    </>
  );
}

// ---------------------------------------------------------------- Quick Notes

export function QuickNotesWidget({ span, instance, preview }: WidgetProps) {
  const { t } = useI18n();
  const id = instance.instanceId;
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(true);
  const ref = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | null>(null);
  // A save that lands after a newer keystroke must not read « saved ».
  const edits = useRef(0);

  useEffect(() => {
    if (preview) return;
    ipc.getNote(id).then(setText).catch(() => undefined);
  }, [id, preview]);

  const flush = useCallback(
    (value: string) => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
      const at = edits.current;
      ipc
        .saveNote(id, value)
        .then(() => at === edits.current && setSaved(true))
        .catch(() => setSaved(false));
    },
    [id],
  );

  const onChange = (value: string) => {
    edits.current += 1;
    setText(value);
    setSaved(false);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flush(value), 400);
  };

  const close = () => {
    if (!saved) flush(text);
    setOpen(false);
  };

  // Picker previews show a localized sample instead of the (empty) stored note.
  const firstLine = (preview ? t("notes.sample") : text).split("\n").find((l) => l.trim()) ?? "";
  return (
    <>
      <WidgetCard span={span} cardRef={ref} onClick={() => !preview && (open ? close() : setOpen(true))}>
        <div className="flex w-full min-w-0 items-center gap-2">
          <StickyNote size={17} className="shrink-0" style={{ color: "var(--lb-amber)" }} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-semibold">{t("notes.title")}</div>
            <div className="truncate lb-muted" style={{ fontSize: "var(--lb-small)" }}>
              {firstLine || t("notes.hint")}
            </div>
          </div>
        </div>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={close} width={340}>
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-semibold">{t("widget.notes.name")}</span>
          <span className="lb-faint" style={{ fontSize: "var(--lb-small)" }}>{saved ? t("common.saved") : t("common.saving")}</span>
        </div>
        <textarea
          autoFocus
          value={text}
          onChange={(e) => onChange(e.target.value)}
          spellCheck
          className="lb-focus lb-thin-scroll h-[220px] w-full resize-none rounded-lg border-none p-2 leading-relaxed outline-none"
          style={{ background: "var(--lb-card)" }}
          placeholder={t("notes.placeholder")}
        />
      </Popover>
    </>
  );
}

// ---------------------------------------------------------------- World clocks

const DEFAULT_WORLD_CLOCKS = [
  { label: "NYC", timeZone: "America/New_York" },
  { label: "LDN", timeZone: "Europe/London" },
  { label: "TYO", timeZone: "Asia/Tokyo" },
];

function AnalogClock({ date, timeZone, size }: { date: Date; timeZone: string; size: number }) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "numeric", hour12: false }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const night = h < 6 || h >= 19;
  const hourAngle = ((h % 12) + m / 60) * 30;
  const minuteAngle = m * 6;
  const c = size / 2;
  const hand = (angle: number, len: number, w: number, color: string) => {
    const rad = ((angle - 90) * Math.PI) / 180;
    return <line x1={c} y1={c} x2={c + Math.cos(rad) * len} y2={c + Math.sin(rad) * len} stroke={color} strokeWidth={w} strokeLinecap="round" />;
  };
  return (
    <svg width={size} height={size} className="shrink-0">
      <circle cx={c} cy={c} r={c - 0.5} fill={night ? "#1C1C22" : "#F2F2F7"} />
      {hand(hourAngle, c * 0.5, 1.8, night ? "#fff" : "#111")}
      {hand(minuteAngle, c * 0.75, 1.3, night ? "#fff" : "#111")}
      <circle cx={c} cy={c} r={1.4} fill="var(--lb-accent)" />
    </svg>
  );
}

export function WorldClocksWidget({ span }: WidgetProps) {
  const settings = useSettings();
  const { t } = useI18n();
  const now = new Date(useNow(60_000));
  const clocks = (settings?.worldClocks?.length ? settings.worldClocks : DEFAULT_WORLD_CLOCKS).slice(0, span === "1x1" ? 1 : span === "2x1" ? 2 : 3);
  return (
    <WidgetCard span={span} className="justify-around gap-1">
      {clocks.map((c) => {
        let time: string;
        let valid = true;
        try {
          time = formatTime(now, c.timeZone);
        } catch {
          time = t("worldClocks.badZone");
          valid = false; // AnalogClock's Intl.DateTimeFormat would throw the same RangeError
        }
        return (
          <div key={`${c.label}-${c.timeZone}`} className="flex min-w-0 items-center gap-1.5">
            {valid && <AnalogClock date={now} timeZone={c.timeZone} size={22} />}
            <div className="min-w-0 leading-tight">
              <div className="truncate font-semibold" style={{ fontSize: "var(--lb-small)" }}>{c.label}</div>
              <div className="truncate tabular-nums lb-muted" style={{ fontSize: "var(--lb-small)" }}>{time}</div>
            </div>
          </div>
        );
      })}
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- Quick folders

const FOLDERS: Array<{ id: string; label: TranslationKey; short: TranslationKey; icon: LucideIcon }> = [
  { id: "downloads", label: "folders.downloads", short: "folders.downloads", icon: Download },
  { id: "screenshots", label: "folders.screenshots", short: "folders.screenshotsShort", icon: Image },
  { id: "recent", label: "folders.recent", short: "folders.recentShort", icon: History },
  { id: "recycle-bin", label: "folders.recycle", short: "folders.recycle", icon: Trash2 },
];

export function QuickFoldersWidget({ span, preview }: WidgetProps) {
  const [error, setError] = useState<string | null>(null);
  const { t } = useI18n();
  const shown = span === "1x1" ? FOLDERS.slice(0, 2) : FOLDERS;
  return (
    <WidgetCard span={span} padded={false} className="gap-0.5 px-1 py-px" title={error ?? undefined}>
      {shown.map(({ id, label, short, icon: Icon }) => (
        <button
          key={id}
          className="lb-icon-btn flex h-full min-w-0 flex-1 flex-col gap-0.5 rounded-[10px]"
          title={t(label)}
          onClick={(e) => {
            e.stopPropagation();
            if (!preview) ipc.openTarget(id).catch((err) => setError(errorMessage(err)));
          }}
        >
          <Icon size={15} className="lb-muted" />
          {span === "3x1" && <span className="max-w-full shrink-0 truncate px-0.5" style={{ fontSize: "calc(var(--lb-small) - 1px)", lineHeight: 1.2 }}>{t(short)}</span>}
        </button>
      ))}
    </WidgetCard>
  );
}

// ---------------------------------------------------------------- Clock

type QuickTimer = { kind: "countdown"; endsAt: number; minutes: number } | { kind: "stopwatch"; startedAt: number } | null;

const TIMER_MINUTES = [5, 15, 25];

export function ClockWidget({ span, instance, preview }: WidgetProps) {
  const { t } = useI18n(); // also re-renders on language change: the tile is formatted dates
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const [timer, setTimer] = useLocalState<QuickTimer>(`orbit.clock.timer.${instance.instanceId}`, null);
  // The tile shows minutes: one aligned tick a minute. A countdown needs seconds and is essential: its end
  // must be noticed even behind a fullscreen app.
  const counting = timer?.kind === "countdown";
  const nowMs = useNow(counting ? 1000 : 60_000, counting);
  const now = new Date(nowMs);

  useEffect(() => {
    if (timer?.kind !== "countdown" || nowMs < timer.endsAt || preview) return;
    setTimer(null);
    void ipc.pushToast({
      id: `clock-timer-${Date.now()}`,
      kind: "system",
      title: t("clock.timerDone", { minutes: timer.minutes }),
      subtitle: formatTime(new Date(nowMs)),
    });
  }, [nowMs, timer, setTimer, preview, t]);

  return (
    <>
      <WidgetCard span={span} cardRef={ref} padded={false} title={formatDateTime(now)}>
        <button
          type="button"
          className="lb-focus flex h-full w-full flex-col items-center justify-center border-none bg-transparent px-1 leading-tight"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => !preview && setOpen((o) => !o)}
        >
          <span className="whitespace-nowrap font-semibold tabular-nums" style={{ fontSize: span === "1x1" ? "var(--lb-font)" : "var(--lb-large)" }}>
            {formatTime(now)}
          </span>
          <span className="whitespace-nowrap lb-muted" style={{ fontSize: "var(--lb-small)" }}>
            {span === "1x1" ? formatNumericDate(now) : formatMediumDate(now)}
          </span>
        </button>
      </WidgetCard>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} width={316}>
        <ClockFlyout timer={timer} setTimer={setTimer} />
      </Popover>
    </>
  );
}

function ClockFlyout({ timer, setTimer }: { timer: QuickTimer; setTimer: (timer: QuickTimer) => void }) {
  const { t } = useI18n();
  const settings = useSettings();
  const now = useNow(250); // mounted only while open
  const date = new Date(now);
  // Seconds into the minute at mount: the CSS sweep starts there, then runs on the compositor.
  const [sweepDelay] = useState(() => -((Date.now() % 60_000) / 1000));
  const h = date.getHours();
  const m = date.getMinutes();
  const sec = date.getSeconds();
  const zones = [{ label: "UTC", timeZone: "UTC" }, ...(settings?.worldClocks ?? DEFAULT_WORLD_CLOCKS).slice(0, 2)];
  const readout =
    timer?.kind === "countdown"
      ? formatClock(Math.max(0, timer.endsAt - now) / 1000)
      : timer?.kind === "stopwatch"
        ? formatClock((now - timer.startedAt) / 1000)
        : null;
  const hand = (angle: number, len: number, width: number) => (
    <line x1={42} y1={42} x2={42} y2={42 - len} stroke="currentColor" strokeWidth={width} strokeLinecap="round" transform={`rotate(${angle} 42 42)`} />
  );
  const pill = (active: boolean) => (active ? { background: "var(--lb-accent)", color: "#fff" } : { background: "var(--lb-track)" });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="font-semibold tabular-nums" style={{ fontSize: 30, letterSpacing: "-0.01em" }}>
            {formatTimeSeconds(date)}
          </div>
          <div className="mt-1 truncate lb-muted first-letter:uppercase" style={{ fontSize: "var(--lb-small)" }}>
            {formatFullDate(date)}
          </div>
        </div>
        <svg width={84} height={84} viewBox="0 0 84 84" aria-hidden="true" className="shrink-0">
          <circle cx={42} cy={42} r={40.5} fill="currentColor" fillOpacity={0.06} stroke="currentColor" strokeOpacity={0.22} />
          <circle cx={42} cy={42} r={37} fill="none" stroke="currentColor" strokeOpacity={0.08} />
          {Array.from({ length: 12 }, (_, i) => (
            <line
              key={i}
              x1={42}
              y1={7}
              x2={42}
              y2={i % 3 === 0 ? 13 : 10}
              stroke="currentColor"
              strokeOpacity={i % 3 === 0 ? 0.7 : 0.35}
              strokeWidth={i % 3 === 0 ? 2 : 1.2}
              strokeLinecap="round"
              transform={`rotate(${i * 30} 42 42)`}
            />
          ))}
          {hand(((h % 12) + m / 60) * 30, 18, 3)}
          {hand((m + sec / 60) * 6, 27, 2.2)}
          <g className="lb-sweep" style={{ animationDelay: `${sweepDelay}s`, transform: `rotate(${sec * 6}deg)` }}>
            <line x1={42} y1={50} x2={42} y2={10} stroke="var(--lb-red)" strokeWidth={1.2} strokeLinecap="round" />
          </g>
          <circle cx={42} cy={42} r={2.4} fill="var(--lb-red)" />
        </svg>
      </div>

      <div className="flex gap-1.5">
        {zones.map((z) => {
          let time: string;
          try {
            time = formatTime(date, z.timeZone);
          } catch {
            time = t("worldClocks.badZone");
          }
          return (
            <div key={`${z.label}-${z.timeZone}`} className="flex min-w-0 flex-1 flex-col items-center rounded-[8px] px-2 py-1.5 leading-tight" style={{ background: "var(--lb-track)" }}>
              <span className="truncate font-semibold lb-faint" style={{ fontSize: "var(--lb-small)" }}>{z.label}</span>
              <span className="truncate tabular-nums">{time}</span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex h-6 items-center justify-between">
          {readout ? (
            <span className="font-semibold tabular-nums">{readout}</span>
          ) : (
            <span className="lb-muted" style={{ fontSize: "var(--lb-small)" }}>{t("clock.quickTimer")}</span>
          )}
          {timer && (
            <button type="button" className="lb-icon-btn lb-focus h-6 w-6" onClick={() => setTimer(null)} aria-label={t("common.reset")}>
              <X size={12} strokeWidth={2.4} />
            </button>
          )}
        </div>
        <div className="flex gap-1.5">
          {TIMER_MINUTES.map((minutes) => {
            const active = timer?.kind === "countdown" && timer.minutes === minutes;
            return (
              <button
                key={minutes}
                type="button"
                className="lb-icon-btn lb-focus h-7 flex-1 px-2 font-semibold tabular-nums"
                style={pill(active)}
                aria-pressed={active}
                onClick={() => setTimer({ kind: "countdown", minutes, endsAt: Date.now() + minutes * 60_000 })}
              >
                {minutes} min
              </button>
            );
          })}
          <button
            type="button"
            className="lb-icon-btn lb-focus h-7 flex-1 px-2"
            style={pill(timer?.kind === "stopwatch")}
            aria-pressed={timer?.kind === "stopwatch"}
            aria-label={t("widget.stopwatch.name")}
            title={t("widget.stopwatch.name")}
            onClick={() => setTimer({ kind: "stopwatch", startedAt: Date.now() })}
          >
            <Timer size={13} strokeWidth={2.4} />
          </button>
        </div>
      </div>
    </div>
  );
}
