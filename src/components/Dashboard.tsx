"use client";

import {
  Check,
  ChevronsDown,
  ChevronsUp,
  Clock,
  GripVertical,
  Heart,
  Eye,
  EyeOff,
  Pause,
  Pin,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  UserRound,
  Users,
} from "lucide-react";
import { DragEvent, FormEvent, KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { defaultTab, tabResetAfterMs } from "@/lib/defaultTab";
import { formatCompletedAt, sortByCompletedAtDesc } from "@/lib/doneTasks";
import { estimateChoices, formatMinutes, splitEstimate } from "@/lib/estimate";
import { applyNoteEnter, prefixFirstNoteLine } from "@/lib/noteList";
import { nextTaskFlagColor } from "@/lib/taskFlags";
import { extraMinutes, hasTimer, isRunning, timerView } from "@/lib/taskTimer";
import { AccountPanel } from "@/components/AccountPanel";
import { usePlanner } from "@/components/PlannerProvider";
import { hasFinePointer, startTouchReorder } from "@/lib/touchReorder";
import type { Horizon, StoredPerson, StoredTask, TaskList } from "@/lib/plannerDocument";

type Task = StoredTask;
type Person = StoredPerson;

type Tab = TaskList | "discuss";

const horizons: Array<[Horizon, string]> = [
  ["overdue", "Overdue"],
  ["today", "Today"],
  ["tomorrow", "Tomorrow"],
  ["this_week", "This week"],
  ["next_week", "Next week"],
  ["later", "Later"],
  ["print", "3D Print"],
];

/** The choices in the due-date lists: "3D Print" is offered only on the Personal tab. */
function horizonsFor(list: TaskList) {
  return list === "personal" ? horizons : horizons.filter(([value]) => value !== "print");
}

const deleteOption = "__delete";
const startOption = "__start";
const timerTickMs = 5000;
const peopleExpandedKey = "focusflow.peopleExpanded";
const demoKey = "focusflow.demo";
const offlineNoticeDelayMs = 5000;

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function saveFlag(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Storage can be unavailable (e.g. private mode); the choice then lasts until the page is closed.
  }
}

const tabs: Array<[Tab, string]> = [
  ["work", "Work"],
  ["personal", "Personal"],
  ["discuss", "Notes & People"],
];

// The screen updates by itself after each change, so there is nothing to reload.
const noChange = async () => {};

export function Dashboard() {
  const planner = usePlanner();
  // The lists live in PlannerProvider and update instantly after every change.
  const { tasks, people, saving, offline, saveError, clearSaveError, inboxProblem, load } = planner;
  const [tab, setTab] = useState<Tab>(() => defaultTab());
  // After a long break the tab is picked again, as if the app was just opened.
  useEffect(() => {
    let hiddenAt: number | null = null;
    function onVisibility() {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null) {
        if (Date.now() - hiddenAt >= tabResetAfterMs) setTab(defaultTab());
        hiddenAt = null;
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  // Right after opening, the copy on the device shows for a moment: warn only if it lasts.
  const [showOffline, setShowOffline] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShowOffline(offline), offline ? offlineNoticeDelayMs : 0);
    return () => window.clearTimeout(timer);
  }, [offline]);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  // Demo mode blurs all personal text so the app can be shown to other people.
  const [demo, setDemo] = useState(() => readFlag(demoKey));

  function toggleDemo() {
    setDemo(!demo);
    saveFlag(demoKey, !demo);
  }

  const refresh = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      await load();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Couldn’t load the lists.");
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, [load]); // only "load": depending on the whole planner would reload after every change

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    function msUntilNextMidnight() {
      const now = new Date();
      const next = new Date(now);
      next.setHours(24, 0, 5, 0);
      return next.getTime() - now.getTime();
    }
    let midnightTimer = window.setTimeout(function tick() {
      void refresh({ silent: true });
      midnightTimer = window.setTimeout(tick, msUntilNextMidnight());
    }, msUntilNextMidnight());
    function onVisible() {
      if (document.visibilityState === "visible") void refresh({ silent: true });
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(midnightTimer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  async function reorderTaskList(
    ids: string[],
    change?: { movedId: string; horizon: Horizon },
  ) {
    try {
      await planner.reorderTasks(ids, change);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Couldn’t change the order.");
    }
  }

  async function patchTask(id: string, patch: Record<string, unknown>) {
    try {
      await planner.patchTask(id, patch as Partial<Task>);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Couldn’t update the task.");
    }
  }

  async function deleteTask(id: string) {
    try {
      await planner.deleteTask(id);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Couldn’t delete the task.");
    }
  }

  async function timerAction(action: "startTimer" | "pauseTimer" | "resetTimer" | "extendEstimate", id: string) {
    try {
      await planner[action](id);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Couldn’t update the timer.");
    }
  }
  const startTimer = (id: string) => timerAction("startTimer", id);

  const listed = tab === "discuss" ? [] : tasks.filter((task) => task.list === tab);
  const active = listed.filter((task) => !["done", "archived"].includes(task.status));
  const toPrint = listed.filter((task) => task.horizon === "print");
  const dated = listed.filter((task) => task.horizon !== "print");
  const fromFamily = dated.filter((task) => task.origin === "family");
  const own = dated.filter((task) => task.origin !== "family");
  // The print queue has no estimates and no timer, and never becomes the current task.
  const current = active.filter((task) => task.horizon !== "print");
  const focus = current.find(isRunning) ?? current.find((task) => task.status === "in_progress") ?? current[0];

  return (
    <main className={`compactShell ${demo ? "demoMode" : ""}`}>
      <div className="appTabs" role="tablist" aria-label="Sections">
        {tabs.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "active" : ""}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab !== "discuss" && <QuickCapture key={tab} list={tab} onCreated={noChange} onError={setToast} />}

      {loading && tasks.length === 0 && people.length === 0 ? <div className="empty">Loading…</div> : (
        tab === "discuss" ? (
          <PeoplePanel people={people} onChanged={noChange} onError={setToast} />
        ) : (
          <div className="tabPage">
            {focus && (
              <div className="compactFocus">
                <span><Sparkles size={13} /> Now</span>
                <strong>{focus.title}</strong>
                {!hasTimer(focus) && (
                  <button className="startButton" onClick={() => startTimer(focus.id)}><Play size={13} /> Start</button>
                )}
                <button onClick={() => patchTask(focus.id, { status: "done" })}><Check size={14} /> Done</button>
                {hasTimer(focus) && (
                  <FocusTimer key={`${focus.id}/${focus.timerStartedAt}`} task={focus} onAction={timerAction} />
                )}
              </div>
            )}
            {tab === "personal" && inboxProblem && <div className="inboxProblem" role="status">{inboxProblem}</div>}
            {fromFamily.length > 0 && (
              <CompactTaskList key={`${tab}/family`} title="From family" tasks={fromFamily} demo={demo} onPatch={patchTask} onStart={startTimer} onDelete={deleteTask} onReorder={reorderTaskList} />
            )}
            <CompactTaskList key={tab} title="Tasks" tasks={own} demo={demo} onPatch={patchTask} onStart={startTimer} onDelete={deleteTask} onReorder={reorderTaskList} />
            {toPrint.length > 0 && (
              <CompactTaskList key={`${tab}/print`} title="3D Print" tasks={toPrint} demo={demo} onPatch={patchTask} onStart={startTimer} onDelete={deleteTask} onReorder={reorderTaskList} />
            )}
          </div>
        )
      )}
      <footer className="appFooter">
        <button type="button" className="footerButton" onClick={() => window.location.reload()} title="Reload the page (like Command+R)">
          <RotateCw size={12} /> Reload
        </button>
        <button
          type="button"
          className={`footerButton ${demo ? "active" : ""}`}
          onClick={toggleDemo}
          aria-pressed={demo}
          title="Blur task titles and notes so the screen can be shown to others"
        >
          {demo ? <EyeOff size={12} /> : <Eye size={12} />} Demo
        </button>
        <button type="button" className="footerButton" onClick={() => setAccountOpen(true)}>
          <UserRound size={12} /> Account
        </button>
      </footer>
      {accountOpen && <AccountPanel onClose={closeAccount} />}
      {showOffline ? (
        <span className="saveStatus offlineStatus" role="status">
          No connection: showing the copy on this device{saving ? ", changes will be sent later" : ""}
        </span>
      ) : saving && <span className="saveStatus" role="status">Saving…</span>}
      {(toast || saveError) && (
        <button className="toast" onClick={() => { setToast(""); clearSaveError(); }}>{toast || saveError}</button>
      )}
    </main>
  );
}

/** The second line of the "Now" card: how much time is left, and the timer buttons. */
function FocusTimer({
  task,
  onAction,
}: {
  task: Task;
  onAction: (action: "startTimer" | "pauseTimer" | "resetTimer" | "extendEstimate", id: string) => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = isRunning(task);
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, timerTickMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [running]);
  const { text, progress, over } = timerView(task, now);
  return (
    <div className={`focusTimer ${over ? "over" : ""} ${running ? "" : "paused"}`}>
      <span className="timerText" role="timer">{text}</span>
      <span className="timerTrack" aria-hidden="true">
        {progress !== null && <span style={{ width: `${progress * 100}%` }} />}
      </span>
      {task.estimateMinutes ? (
        <button onClick={() => onAction("extendEstimate", task.id)} title="Add time to the estimate">+{extraMinutes} min</button>
      ) : null}
      <button
        onClick={() => onAction(running ? "pauseTimer" : "startTimer", task.id)}
        aria-label={running ? "Pause the timer" : "Continue the timer"}
        title={running ? "Pause" : "Continue"}
      >
        {running ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <button onClick={() => onAction("resetTimer", task.id)} aria-label="Reset the timer" title="Reset the timer">
        <RotateCcw size={14} />
      </button>
    </div>
  );
}

function QuickCapture({
  list,
  onCreated,
  onError,
}: {
  list: TaskList;
  onCreated: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const planner = usePlanner();
  const [title, setTitle] = useState("");
  const [horizon, setHorizon] = useState<Horizon>("today");
  const captured = horizon === "print" ? { title, estimateMinutes: null } : splitEstimate(title);
  const choices = horizonsFor(list);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    try {
      await planner.createTask({ ...captured, horizon, list });
    } catch (error) {
      return onError(error instanceof Error ? error.message : "Couldn’t create the task.");
    }
    setTitle("");
    setHorizon("today");
    await onCreated();
  }
  function onShortcut(event: KeyboardEvent<HTMLFormElement>) {
    if (event.altKey || event.shiftKey || event.repeat) return;
    if (!event.metaKey && !event.ctrlKey) return;
    const match = /^Digit([1-9])$/.exec(event.code);
    const choice = match && choices[Number(match[1]) - 1];
    if (!choice) return;
    event.preventDefault();
    setHorizon(choice[0]);
  }
  return (
    <form className="quickCapture" onSubmit={submit} onKeyDown={onShortcut}>
      <Plus size={20} />
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Capture a task and clear your head…"
        aria-label="New task"
        title="Add an estimate at the end if you like: 30m, 1h, 1h 30m"
      />
      {captured.estimateMinutes && <span className="capturedEstimate">{formatMinutes(captured.estimateMinutes)}</span>}
      <select
        value={horizon}
        onChange={(event) => setHorizon(event.target.value as Horizon)}
        aria-label="Due date for the new task"
        title={choices.map(([, label], index) => `Control+${index + 1} ${label}`).join(", ")}
      >
        {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="submit" aria-label="Add task">Enter</button>
    </form>
  );
}

function CompactTaskList({
  title,
  tasks,
  demo,
  onPatch,
  onStart,
  onDelete,
  onReorder,
}: {
  title: string;
  tasks: Task[];
  demo: boolean;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onStart: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onReorder: (ids: string[], change?: { movedId: string; horizon: Horizon }) => Promise<void>;
}) {
  const [filter, setFilter] = useState<"active" | "done">("active");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overIndex, setDropIndex] = useState<number | null>(null);
  // A task dragged over from the other list can’t be dropped here, so no place is marked.
  const dropIndex = draggingId ? overIndex : null;
  const filtered = tasks.filter((task) =>
    filter === "done" ? task.status === "done" : !["done", "archived"].includes(task.status),
  );
  const visible = filter === "done" ? sortByCompletedAtDesc(filtered) : filtered;

  function moveTask(fromId: string, index: number) {
    const from = visible.findIndex((task) => task.id === fromId);
    if (from < 0 || index < 0 || index > visible.length || from === index || from + 1 === index) {
      setDraggingId(null);
      setDropIndex(null);
      return;
    }
    const source = visible[from];
    const targetHorizon = (index >= visible.length ? visible[visible.length - 1] : visible[index]).horizon;
    const next = [...visible];
    const [moved] = next.splice(from, 1);
    next.splice(index > from ? index - 1 : index, 0, { ...moved, horizon: targetHorizon });
    const groupIds = next.filter((task) => task.horizon === targetHorizon).map((task) => task.id);
    setDraggingId(null);
    setDropIndex(null);
    void onReorder(
      groupIds,
      targetHorizon === source.horizon ? undefined : { movedId: fromId, horizon: targetHorizon },
    );
  }

  const groups: Array<{ horizon: Horizon; entries: Array<{ task: Task; index: number }> }> = [];
  if (filter !== "done") {
    visible.forEach((task, index) => {
      const current = groups[groups.length - 1];
      if (current?.horizon === task.horizon) current.entries.push({ task, index });
      else groups.push({ horizon: task.horizon, entries: [{ task, index }] });
    });
  }

  function renderRow(task: Task, index: number) {
    return (
      <TaskRow
        key={task.id}
        task={task}
        dragging={draggingId === task.id}
        dropBefore={filter !== "done" && dropIndex === index}
        dropAfter={filter !== "done" && index === visible.length - 1 && dropIndex === visible.length}
        demo={demo}
        onPatch={onPatch}
        onStart={onStart}
        onDelete={onDelete}
        onToggleFlag={() => {
          void onPatch(task.id, {
            flagColor: task.flagColor
              ? null
              : nextTaskFlagColor(tasks.map((item) => item.flagColor)),
          });
        }}
        onDragStart={() => setDraggingId(task.id)}
        onDragEnd={() => {
          setDraggingId(null);
          setDropIndex(null);
        }}
        onDragOverIndex={(nextIndex) => setDropIndex(nextIndex)}
        onDrop={(nextIndex) => draggingId && moveTask(draggingId, nextIndex)}
        onTouchDrop={(nextIndex) => moveTask(task.id, nextIndex)}
        index={index}
      />
    );
  }

  return (
    <section className="compactSection" data-reorder-list="">
      <div className="compactSectionHead">
        <h2>{title} <small>{visible.length}</small></h2>
        <div className="segmented">
          <button className={filter === "active" ? "active" : ""} onClick={() => setFilter("active")}>Active</button>
          <button className={filter === "done" ? "active" : ""} onClick={() => setFilter("done")}>Done</button>
        </div>
      </div>
      <div
        className={`compactTaskList ${filter === "done" ? "doneList" : ""}`}
        onDragOver={(event) => event.preventDefault()}
      >
        {visible.length ? (
          filter === "done" ? visible.map((task, index) => renderRow(task, index)) : groups.map((group) => (
            <div className={`horizonGroup group-${group.horizon}`} key={group.horizon}>
              {/* The print section has one group, already named by the section title. */}
              {group.horizon !== "print" && (
                <div className="horizonLabel">
                  {horizons.find(([value]) => value === group.horizon)?.[1]}
                  <GroupEstimate tasks={group.entries.map(({ task }) => task)} />
                </div>
              )}
              {group.entries.map(({ task, index }) => renderRow(task, index))}
            </div>
          ))
        ) : <div className="miniEmpty">No tasks</div>}
        {filter !== "done" && visible.length > 0 && (
          <div
            className={`dropTail ${dropIndex === visible.length ? "active" : ""}`}
            data-reorder-index={visible.length}
            data-reorder-tail=""
            onDragOver={(event) => {
              event.preventDefault();
              setDropIndex(visible.length);
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (draggingId) moveTask(draggingId, visible.length);
            }}
          />
        )}
      </div>
    </section>
  );
}

function PeoplePanel({
  people,
  onChanged,
  onError,
}: {
  people: Person[];
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const planner = usePlanner();
  const [name, setName] = useState("");
  // Remember "Expand all" / "Collapse all" on this device.
  const [expandedAll, setExpandedAll] = useState(() => {
    try {
      return window.localStorage.getItem(peopleExpandedKey) === "1";
    } catch {
      return false;
    }
  });

  function toggleExpanded() {
    const next = !expandedAll;
    setExpandedAll(next);
    try {
      window.localStorage.setItem(peopleExpandedKey, next ? "1" : "0");
    } catch {
      // Storage can be unavailable (e.g. private mode); the choice then lasts until the page is closed.
    }
  }

  async function addCard(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await planner.createPerson(name);
    } catch (error) {
      return onError(error instanceof Error ? error.message : "Couldn’t add the card.");
    }
    setName("");
    await onChanged();
  }

  async function savePerson(id: string, patch: Record<string, string | boolean>) {
    try {
      await planner.patchPerson(id, patch as Partial<Pick<Person, "name" | "topics" | "pinned">>);
    } catch (error) {
      return onError(error instanceof Error ? error.message : "Couldn’t update the person.");
    }
    await onChanged();
  }

  return (
    <section className="compactSection peoplePanel discussPage">
      <div className="compactSectionHead">
        <h2><Users size={16} /> Notes &amp; People <small>{people.length}</small></h2>
        {people.length > 0 && (
          <button
            type="button"
            className="quietToggle"
            onClick={toggleExpanded}
          >
            {expandedAll ? <ChevronsUp size={14} /> : <ChevronsDown size={14} />}
            {expandedAll ? "Collapse all" : "Expand all"}
          </button>
        )}
      </div>
      <form className="addPerson" onSubmit={addCard}>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Add a person or a note…"
          aria-label="New person or note"
        />
        <button className="iconButton" type="submit" title="Add"><Plus size={15} /></button>
      </form>
      <PeopleList people={people} expandedAll={expandedAll} onSave={savePerson} onChanged={onChanged} onError={onError} />
    </section>
  );
}

function PeopleList({
  people,
  expandedAll,
  onSave,
  onChanged,
  onError,
}: {
  people: Person[];
  expandedAll: boolean;
  onSave: (id: string, patch: Record<string, string | boolean>) => Promise<void>;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const planner = usePlanner();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  async function movePerson(fromId: string, index: number) {
    const from = people.findIndex((person) => person.id === fromId);
    if (from < 0 || index < 0 || index > people.length || from === index || from + 1 === index) {
      setDraggingId(null);
      setDropIndex(null);
      return;
    }
    const source = people[from];
    const pinned = (index >= people.length ? people[people.length - 1] : people[index]).pinned;
    const next = [...people];
    const [moved] = next.splice(from, 1);
    next.splice(index > from ? index - 1 : index, 0, { ...moved, pinned });
    const groupIds = next.filter((person) => person.pinned === pinned).map((person) => person.id);
    setDraggingId(null);
    setDropIndex(null);
    try {
      await planner.reorderPeople(
        groupIds,
        pinned === source.pinned ? undefined : { movedId: fromId, pinned },
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : "Couldn’t change the order.");
    }
    await onChanged();
  }

  return (
    <div className={`peopleList ${expandedAll ? "expanded" : ""}`}>
      {people.length ? people.map((person, index) => (
        <div key={person.id}>
          {(person.pinned ? index === 0 : index > 0 && people[index - 1].pinned) && (
            <div className="horizonLabel">{person.pinned ? "Pinned" : "Everyone else"}</div>
          )}
          <PersonEditor
            person={person}
            index={index}
            expanded={expandedAll}
            dragging={draggingId === person.id}
            dropBefore={dropIndex === index}
            dropAfter={index === people.length - 1 && dropIndex === people.length}
            onSave={(patch) => onSave(person.id, patch)}
            onDelete={async () => {
              try {
                await planner.deletePerson(person.id);
              } catch (error) {
                onError(error instanceof Error ? error.message : "Couldn’t delete the person.");
              }
              await onChanged();
            }}
            onDragStart={() => setDraggingId(person.id)}
            onDragEnd={() => {
              setDraggingId(null);
              setDropIndex(null);
            }}
            onDragOver={() => setDropIndex(index)}
            onDrop={() => draggingId && void movePerson(draggingId, index)}
            onTouchOver={(nextIndex) => setDropIndex(nextIndex)}
            onTouchDrop={(nextIndex) => void movePerson(person.id, nextIndex)}
          />
        </div>
      )) : <div className="miniEmpty">Add a person to discuss things with, or a note</div>}
    </div>
  );
}

function PersonEditor({
  person,
  index,
  expanded,
  dragging,
  dropBefore,
  dropAfter,
  onSave,
  onDelete,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onTouchOver,
  onTouchDrop,
}: {
  person: Person;
  index: number;
  expanded: boolean;
  dragging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onSave: (patch: Record<string, string | boolean>) => Promise<void>;
  onDelete: () => Promise<void>;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  onTouchOver: (index: number) => void;
  onTouchDrop: (index: number) => void;
}) {
  const [name, setName] = useState(person.name);
  const [topics, setTopics] = useState(person.topics);
  const [savedName, setSavedName] = useState(person.name);
  const [savedTopics, setSavedTopics] = useState(person.topics);
  const topicsRef = useRef<HTMLTextAreaElement>(null);
  const cursorRef = useRef<number | null>(null);
  // Show changes made on another device, unless this field is being edited here.
  if (savedName !== person.name) {
    setSavedName(person.name);
    if (name === savedName) setName(person.name);
  }
  if (savedTopics !== person.topics) {
    setSavedTopics(person.topics);
    if (topics === savedTopics) setTopics(person.topics);
  }

  useLayoutEffect(() => {
    const element = topicsRef.current;
    if (!element) return;
    if (cursorRef.current != null) {
      element.setSelectionRange(cursorRef.current, cursorRef.current);
      cursorRef.current = null;
    }
    if (expanded) {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    } else {
      element.style.height = "";
    }
  }, [expanded, topics]);
  return (
    <article
      className={`personCard ${person.pinned ? "pinned" : ""} ${dragging ? "dragging" : ""} ${dropBefore ? "dropBefore" : ""} ${dropAfter ? "dropAfter" : ""}`}
      data-reorder-index={index}
      onDragOver={(event) => {
        event.preventDefault();
        onDragOver();
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop();
      }}
    >
      <div>
        <span
          className="dragHandle"
          draggable={hasFinePointer()}
          aria-label="Move person"
          onPointerDown={(event) => startTouchReorder(event, {
            onStart: onDragStart,
            onOver: onTouchOver,
            onDrop: onTouchDrop,
            onEnd: onDragEnd,
          })}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", person.id);
            onDragStart();
          }}
          onDragEnd={onDragEnd}
        >
          <GripVertical size={14} />
        </span>
        <input
          className="personName"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => name.trim() && name !== person.name && void onSave({ name })}
        />
        <button
          className={`pinButton ${person.pinned ? "active" : ""}`}
          onClick={() => void onSave({ pinned: !person.pinned })}
          title={person.pinned ? "Unpin" : "Pin"}
          aria-label={person.pinned ? "Unpin" : "Pin"}
          aria-pressed={person.pinned}
        >
          <Pin size={14} />
        </button>
        <button className="deleteIcon" onClick={() => void onDelete()} title="Delete"><Trash2 size={13} /></button>
      </div>
      <textarea
        ref={topicsRef}
        className={expanded ? "expanded" : ""}
        value={topics}
        onChange={(event) => {
          const next = prefixFirstNoteLine(topics, event.target.value);
          if (next !== event.target.value) cursorRef.current = next.length;
          setTopics(next);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const element = event.currentTarget;
          const start = element.selectionStart ?? topics.length;
          const end = element.selectionEnd ?? topics.length;
          const next = applyNoteEnter(topics, start, end);
          cursorRef.current = next.cursor;
          setTopics(next.value);
        }}
        onBlur={() => topics !== person.topics && void onSave({ topics })}
        placeholder="Topics, questions, notes…"
      />
    </article>
  );
}

/** The sum of the estimates in a group, or nothing if no task has one. */
function GroupEstimate({ tasks }: { tasks: Task[] }) {
  const estimated = tasks.filter((task) => task.estimateMinutes);
  if (!estimated.length) return null;
  const total = estimated.reduce((sum, task) => sum + (task.estimateMinutes ?? 0), 0);
  return (
    <span className="groupEstimate" title={`${estimated.length} of ${tasks.length} tasks have an estimate`}>
      {" · "}{formatMinutes(total)}
    </span>
  );
}

/** A small label with an invisible list over it, so it takes no more room than its text. */
function EstimateChip({ task, onPatch }: { task: Task; onPatch: (id: string, patch: Record<string, unknown>) => Promise<void> }) {
  const current = task.estimateMinutes ?? 0;
  const choices = !current || estimateChoices.includes(current)
    ? estimateChoices
    : [...estimateChoices, current].sort((a, b) => a - b);
  return (
    <span className={`estimateChip ${current ? "" : "unset"} ${isRunning(task) ? "running" : ""}`} title="Estimate">
      {current ? formatMinutes(current) : <Clock size={14} />}
      <select
        value={current}
        onChange={(event) => void onPatch(task.id, { estimateMinutes: Number(event.target.value) || null })}
        onDragStart={(event) => event.preventDefault()}
        aria-label="Estimate"
      >
        <option value={0}>No estimate</option>
        {choices.map((minutes) => <option key={minutes} value={minutes}>{formatMinutes(minutes)}</option>)}
      </select>
    </span>
  );
}

function TaskEditor({
  task,
  onPatch,
}: {
  task: Task;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
}) {
  const [title, setTitle] = useState(task.title);
  const [savedTitle, setSavedTitle] = useState(task.title);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  if (savedTitle !== task.title) {
    setSavedTitle(task.title);
    if (title === savedTitle) setTitle(task.title);
  }

  // "30m" added at the end of the title becomes the estimate, like in the field for new tasks.
  function saveTitle() {
    if (!title.trim() || title === task.title) return;
    const next = task.horizon === "print" ? { title, estimateMinutes: null } : splitEstimate(title);
    setTitle(next.title);
    void onPatch(task.id, next.estimateMinutes ? next : { title: next.title });
  }

  useLayoutEffect(() => {
    const element = titleRef.current;
    if (!element) return;
    element.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    const maxHeight = Math.ceil((Number.isFinite(lineHeight) ? lineHeight : 20) * 2);
    const nextHeight = Math.min(element.scrollHeight, maxHeight);
    element.style.height = `${nextHeight}px`;
    element.style.overflowY = element.scrollHeight > maxHeight + 2 ? "auto" : "hidden";
  }, [title]);

  return (
    <div className="taskBody">
      <div className="taskTitleRow">
        {task.flagColor && (
          <span className="taskFlag" style={{ color: task.flagColor }} aria-hidden="true">!</span>
        )}
        <textarea
          ref={titleRef}
          className="taskTitle"
          rows={1}
          value={title}
          aria-label="Task title"
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onBlur={saveTitle}
        />
      </div>
    </div>
  );
}

function TaskRow({
  task,
  index,
  dragging,
  dropBefore,
  dropAfter,
  demo,
  onPatch,
  onStart,
  onDelete,
  onToggleFlag,
  onDragStart,
  onDragEnd,
  onDragOverIndex,
  onDrop,
  onTouchDrop,
}: {
  task: Task;
  index: number;
  dragging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  demo: boolean;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onStart: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onToggleFlag: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOverIndex: (index: number) => void;
  onDrop: (index: number) => void;
  onTouchDrop: (index: number) => void;
}) {
  const ignoreDrag = useRef(false);

  function startDrag(event: DragEvent) {
    if (ignoreDrag.current) {
      event.preventDefault();
      ignoreDrag.current = false;
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", task.id);
    onDragStart();
  }

  return (
    <article
      className={`taskRow ${task.status === "done" ? "done" : ""} ${dragging ? "dragging" : ""} ${dropBefore ? "dropBefore" : ""} ${dropAfter ? "dropAfter" : ""}`}
      data-reorder-index={task.status === "done" ? undefined : index}
      onDragOver={(event) => {
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        onDragOverIndex(event.clientY > bounds.top + bounds.height / 2 ? index + 1 : index);
      }}
      onDrop={(event) => {
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        onDrop(event.clientY > bounds.top + bounds.height / 2 ? index + 1 : index);
      }}
    >
      <span
        className="dragHandle"
        draggable={task.status !== "done" && hasFinePointer()}
        aria-label={task.status === "done" ? "Double-click to flag" : "Move task. Double-click to flag"}
        title={task.status === "done" ? "Double-click to flag" : "Drag to reorder. Double-click to flag"}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          ignoreDrag.current = true;
          onToggleFlag();
        }}
        onDragStart={(event) => startDrag(event)}
        onDragEnd={onDragEnd}
        onPointerDown={(event) => task.status !== "done" && startTouchReorder(event, {
          onStart: onDragStart,
          onOver: onDragOverIndex,
          onDrop: onTouchDrop,
          onEnd: onDragEnd,
        })}
      >
        <GripVertical size={14} />
      </span>
      <TaskEditor task={task} onPatch={onPatch} />
      {task.horizon === "print" && task.origin === "family" && <Heart className="familyMark" size={14} role="img" aria-label="From family" />}
      {task.status === "done" && task.completedAt && (
        <time className="completedAt" dateTime={task.completedAt}>
          {formatCompletedAt(task.completedAt)}
        </time>
      )}
      {task.status !== "done" && task.horizon !== "print" && <EstimateChip task={task} onPatch={onPatch} />}
      <select
        className={`horizon horizon-${task.horizon}`}
        value={task.horizon}
        onChange={(event) => {
          const value = event.target.value;
          if (value === startOption) {
            void onStart(task.id);
            return;
          }
          if (value !== deleteOption) {
            void onPatch(task.id, { horizon: value });
            return;
          }
          // The list goes back to the current due date by itself; delete only after confirmation.
          const name = demo ? "this task" : `the task “${task.title}”`;
          if (window.confirm(`Delete ${name}? This can’t be undone.`)) void onDelete(task.id);
        }}
        onDragStart={(event) => event.preventDefault()}
        aria-label="Due"
      >
        {horizonsFor(task.list).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option disabled>──────</option>
        {task.status !== "done" && task.horizon !== "print" && !isRunning(task) && <option value={startOption}>Start timer</option>}
        <option value={deleteOption}>Delete task…</option>
      </select>
      <button
        type="button"
        className={`completeButton ${task.status === "done" ? "isDone" : ""}`}
        title={task.status === "done" ? "Reopen" : "Mark done"}
        aria-label={task.status === "done" ? "Reopen task" : "Mark task done"}
        onClick={() => void onPatch(task.id, { status: task.status === "done" ? "planned" : "done" })}
        onDragStart={(event) => event.preventDefault()}
      >
        <Check size={13} />
      </button>
    </article>
  );
}

