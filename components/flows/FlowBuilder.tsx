"use client";

import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Background,
  Controls,
  ReactFlow,
  useNodesState,
  type Connection,
  type Edge,
  type ReactFlowInstance,
} from "@xyflow/react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, Loader2, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { saveFlow, setFlowActive } from "@/app/dashboard/automations/flows/actions";
import type { ReelUse } from "@/components/automations/ReelPicker";
import { ReplyLanguagePicker, useReplyLanguage } from "@/components/automations/ReplyLanguage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { translateDefinition, translateReady } from "@/lib/auto-reply/reply-locale";
import type { Locale } from "@/lib/i18n/config";
import { useDict } from "@/lib/i18n/I18nProvider";
import {
  NODE_TYPES,
  nodeExits,
  parseDefinition,
  type FlowDefinition,
  type FlowNodeType,
  type FlowTrigger,
} from "@/lib/flows/definition";
import { newNode } from "@/lib/flows/templates";
import { triggerFromRow, type FlowFile, type FlowRow } from "@/lib/flows/types";
import { hasErrors, validateFlow } from "@/lib/flows/validate";
import { NODE_COMPONENTS, TRIGGER_ID, type CanvasNode, type Severity } from "./CanvasNodes";
import { LocaleDirection } from "./LocaleDirection";
import { StepPanel } from "./StepPanel";
import { TriggerPanel } from "./TriggerPanel";
import { STEP_ICONS, stepLabel } from "./step-meta";

const STEP_GAP = 300;

/** Steps whose links point at something that still exists. */
function tidy(definition: FlowDefinition): FlowDefinition {
  const ids = new Set(definition.nodes.map((n) => n.id));
  return {
    start: definition.start && ids.has(definition.start) ? definition.start : null,
    nodes: definition.nodes.map((node) => {
      const exits = new Set(nodeExits(node));
      return {
        ...node,
        out: Object.fromEntries(
          Object.entries(node.out).filter(([exit, target]) => exits.has(exit) && ids.has(target))
        ),
      };
    }),
  };
}

export function FlowBuilder({
  flow,
  initialFiles,
  profileUrl,
  reelUse,
}: {
  flow: FlowRow;
  initialFiles: FlowFile[];
  profileUrl: string;
  reelUse: ReelUse;
}) {
  const fullDict = useDict();
  const dict = fullDict.flows;
  const texts = useReplyLanguage().dict.flows.defaults;
  const router = useRouter();
  const confirm = useConfirm();

  const [name, setName] = useState(flow.name);
  const [active, setActive] = useState(flow.is_active);
  const [trigger, setTrigger] = useState<FlowTrigger>(() => triggerFromRow(flow));
  const [definition, setDefinition] = useState<FlowDefinition>(() => parseDefinition(flow.definition));
  const [files, setFiles] = useState(initialFiles);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, startTransition] = useTransition();
  const panelRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<ReactFlowInstance<CanvasNode, Edge> | null>(null);

  // The canvas owns where things are; `definition` owns what they are. Positions
  // are read back from the canvas on save.
  const [canvasNodes, setCanvasNodes, onNodesChange] = useNodesState<CanvasNode>(
    useMemo(() => {
      const start = definition.nodes.find((n) => n.id === definition.start) ?? definition.nodes[0];
      const origin = start?.position ?? { x: STEP_GAP, y: 0 };
      return [
        {
          id: TRIGGER_ID,
          type: "trigger" as const,
          position: { x: origin.x - STEP_GAP, y: origin.y },
          deletable: false,
          data: { trigger, severity: null },
        },
        ...definition.nodes.map((step) => ({
          id: step.id,
          type: "step" as const,
          position: step.position,
          data: { step, severity: null, fileNames: new Map<string, string>() },
        })),
      ];
      // Only the first render's value is used.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  const fileNames = useMemo(() => new Map(files.map((f) => [f.id, f.name])), [files]);
  const issues = useMemo(
    () => validateFlow(definition, trigger, new Map(files.map((f) => [f.id, f.size_bytes]))),
    [definition, trigger, files]
  );

  const nodes = useMemo<CanvasNode[]>(() => {
    const severity = (id: string | null): Severity => {
      const own = issues.filter((i) => i.nodeId === id);
      if (own.length === 0) return null;
      return hasErrors(own) ? "error" : "warning";
    };
    const steps = new Map(definition.nodes.map((n) => [n.id, n]));
    return canvasNodes.flatMap((node): CanvasNode[] => {
      const selected = node.id === selectedId;
      if (node.type === "trigger") {
        return [{ ...node, selected, data: { trigger, severity: severity(null) } }];
      }
      const step = steps.get(node.id);
      return step
        ? [{ ...node, selected, data: { step, severity: severity(node.id), fileNames } }]
        : [];
    });
  }, [canvasNodes, definition, trigger, issues, fileNames, selectedId]);

  const edges = useMemo<Edge[]>(() => {
    const clean = tidy(definition);
    const list = clean.nodes.flatMap((node) =>
      Object.entries(node.out).map(([exit, target]) => ({ source: node.id, sourceHandle: exit, target }))
    );
    if (clean.start) list.unshift({ source: TRIGGER_ID, sourceHandle: "next", target: clean.start });
    return list.map((edge) => {
      const id = `${edge.source}:${edge.sourceHandle}`;
      return { ...edge, id, selected: id === selectedEdge };
    });
  }, [definition, selectedEdge]);

  const change = useCallback((next: (current: FlowDefinition) => FlowDefinition) => {
    setDefinition(next);
    setDirty(true);
  }, []);

  const link = useCallback(
    (source: string, exit: string, target: string | null) =>
      change((current) =>
        source === TRIGGER_ID
          ? { ...current, start: target }
          : {
              ...current,
              nodes: current.nodes.map((node) => {
                if (node.id !== source) return node;
                const out = { ...node.out };
                if (target) out[exit] = target;
                else delete out[exit];
                return { ...node, out };
              }),
            }
      ),
    [change]
  );

  /** Ready-made texts change language; the ones the owner wrote stay as they are. */
  const translate = (locale: Locale) => {
    const nextDefinition = translateDefinition(definition, locale);
    const publicReplies = trigger.publicReplies.map((reply) => translateReady(reply, locale));
    if (
      JSON.stringify([nextDefinition, publicReplies]) ===
      JSON.stringify([definition, trigger.publicReplies])
    ) {
      return;
    }
    change(() => nextDefinition);
    setTrigger({ ...trigger, publicReplies });
  };

  const select = (id: string | null) => {
    setSelectedId(id);
    setSelectedEdge(null);
    // On phones the settings sit under the canvas.
    if (id && window.innerWidth < 1024) {
      requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  };

  const addStep = (type: FlowNodeType, after?: { source: string; exit: string }) => {
    const id = `n${crypto.randomUUID().slice(0, 8)}`;
    const from = after
      ? canvasNodes.find((n) => n.id === after.source)
      : canvasNodes.reduce((a, b) => (b.position.x > a.position.x ? b : a));
    const siblings = after
      ? Object.values(definition.nodes.find((n) => n.id === after.source)?.out ?? {}).length
      : 0;
    const position = {
      x: (from?.position.x ?? 0) + STEP_GAP,
      y: (from?.position.y ?? 0) + siblings * 220,
    };
    const step = newNode(type, id, position, texts, profileUrl);
    setCanvasNodes((current) => [
      ...current,
      { id, type: "step", position, data: { step, severity: null, fileNames } },
    ]);
    change((current) => ({ start: current.start ?? id, nodes: [...current.nodes, step] }));
    if (after) link(after.source, after.exit, id);
    select(id);
    const canvas = canvasRef.current;
    canvas?.setCenter(position.x + 125, position.y + 60, {
      zoom: Math.max(canvas.getZoom(), 0.7),
      duration: 300,
    });
  };

  /** From the toolbar: continues the selected step when it has a free exit. */
  const addFromToolbar = (type: FlowNodeType) => {
    const from = definition.nodes.find((n) => n.id === selectedId);
    const ids = new Set(definition.nodes.map((n) => n.id));
    const exit = from && nodeExits(from).find((e) => !ids.has(from.out[e] ?? ""));
    addStep(type, from && exit ? { source: from.id, exit } : undefined);
  };

  const removeSteps = (ids: string[]) => {
    change((current) =>
      tidy({ ...current, nodes: current.nodes.filter((n) => !ids.includes(n.id)) })
    );
    setCanvasNodes((current) => current.filter((n) => !ids.includes(n.id)));
    if (selectedId && ids.includes(selectedId)) setSelectedId(null);
  };

  const save = async (): Promise<boolean> => {
    const positions = new Map(canvasNodes.map((n) => [n.id, n.position]));
    const clean = tidy(definition);
    const result = await saveFlow({
      id: flow.id,
      name: name.trim() || flow.name,
      trigger,
      definition: {
        ...clean,
        nodes: clean.nodes.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })),
      },
    });
    if ("error" in result) {
      toast.error(result.error);
      return false;
    }
    setDirty(false);
    return true;
  };

  const toggle = async () => {
    if (!active && hasErrors(issues)) {
      toast.error(dict.builder.fixFirst);
      return;
    }
    // Turning off must work even when the edits on screen can't be saved.
    if (!active && dirty && !(await save())) return;
    const result = await setFlowActive(flow.id, !active);
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    toast.success(active ? dict.builder.turnedOff : dict.builder.turnedOn);
    setActive(!active);
  };

  const run = (work: () => Promise<unknown>) =>
    startTransition(async () => {
      try {
        await work();
      } catch {
        toast.error(dict.errors.failed);
      }
    });

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const step = definition.nodes.find((n) => n.id === selectedId);
  const customFields = [
    ...new Set(
      definition.nodes.flatMap((n) =>
        n.type === "ask" && n.data.field === "custom" && n.data.fieldKey.trim() ? [n.data.fieldKey.trim()] : []
      )
    ),
  ];
  const selectedIssues = issues.filter((i) =>
    selectedId === TRIGGER_ID ? i.nodeId === null : i.nodeId === selectedId
  );

  return (
    <LocaleDirection>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="icon" aria-label={fullDict.automations.page.title}>
          <Link
            href="/dashboard/automations"
            onClick={async (event) => {
              if (!dirty) return;
              event.preventDefault();
              if (await confirm({ title: dict.builder.leaveConfirm, destructive: true })) {
                router.push("/dashboard/automations");
              }
            }}
          >
            <ArrowLeft className="rtl:rotate-180" />
          </Link>
        </Button>
        <Input
          dir="auto"
          aria-label={dict.builder.nameLabel}
          className="w-full max-w-72 font-medium"
          maxLength={120}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
        />
        <Badge variant={active ? "default" : "secondary"}>{active ? dict.list.active : dict.list.paused}</Badge>
        <span className="text-xs text-muted-foreground" role="status">
          {pending ? dict.builder.saving : dirty ? dict.builder.unsaved : ""}
        </span>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <ReplyLanguagePicker compact onPick={translate} />
          <Button type="button" variant="outline" size="lg" disabled={pending} onClick={() => run(toggle)}>
            {active ? dict.builder.turnOff : dict.builder.turnOn}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={pending || !dirty}
            onClick={() => run(async () => (await save()) && toast.success(dict.builder.saved))}
          >
            {pending ? <Loader2 className="animate-spin" /> : null}
            {dict.builder.save}
          </Button>
        </div>
      </div>

      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label={dict.builder.addStep}>
        {NODE_TYPES.map((type) => {
          const Icon = STEP_ICONS[type];
          return (
            <Button
              key={type}
              type="button"
              variant="outline"
              title={dict.nodes[type].desc}
              onClick={() => addFromToolbar(type)}
            >
              <Icon className="text-accent-brand" />
              {dict.nodes[type].name}
            </Button>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* The canvas always runs left to right; texts inside keep their own direction. */}
        <div
          dir="ltr"
          className="h-[55dvh] min-h-[360px] overflow-hidden rounded-xl border border-border bg-background lg:h-[72dvh]"
        >
          <ReactFlow<CanvasNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_COMPONENTS}
            onNodesChange={onNodesChange}
            onInit={(instance) => {
              canvasRef.current = instance;
            }}
            onNodeDragStop={() => setDirty(true)}
            onNodeClick={(_, node) => select(node.id)}
            onEdgeClick={(_, edge) => {
              setSelectedId(null);
              setSelectedEdge(edge.id);
            }}
            onPaneClick={() => select(null)}
            onNodesDelete={(deleted) => removeSteps(deleted.map((n) => n.id))}
            onEdgesDelete={(deleted) =>
              deleted.forEach((edge) => link(edge.source, edge.sourceHandle ?? "next", null))
            }
            onConnect={(c: Connection) => link(c.source, c.sourceHandle ?? "next", c.target)}
            isValidConnection={(c) => c.source !== c.target && c.target !== TRIGGER_ID}
            deleteKeyCode={["Backspace", "Delete"]}
            defaultEdgeOptions={{ interactionWidth: 24, style: { strokeWidth: 2 } }}
            connectionRadius={40}
            minZoom={0.2}
            fitView
            fitViewOptions={{ maxZoom: 1, padding: "28px" }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        <aside
          ref={panelRef}
          className="scroll-mt-20 rounded-xl border border-border bg-card p-4 lg:max-h-[72dvh] lg:overflow-y-auto"
        >
          {step || selectedId === TRIGGER_ID ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <h2 className="font-semibold">
                  {step ? dict.nodes[step.type].name : dict.trigger.title}
                </h2>
                <div className="ms-auto flex gap-1">
                  {step ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={dict.builder.deleteStep}
                      title={dict.builder.deleteStep}
                      onClick={() => removeSteps([step.id])}
                    >
                      <Trash2 className="text-danger" />
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={dict.builder.closePanel}
                    onClick={() => select(null)}
                  >
                    <X />
                  </Button>
                </div>
              </div>
              {selectedIssues.length > 0 ? (
                <ul className="space-y-1.5">
                  {selectedIssues.map((issue) => (
                    <IssueLine key={issue.code} severity={issue.severity} text={dict.issues[issue.code]} />
                  ))}
                </ul>
              ) : null}
              {step ? (
                <StepPanel
                  key={step.id}
                  step={step}
                  steps={definition.nodes}
                  files={files}
                  customFields={customFields}
                  onChange={(next) =>
                    change((current) => ({
                      ...current,
                      nodes: current.nodes.map((n) => (n.id === next.id ? next : n)),
                    }))
                  }
                  onUploaded={(file) => setFiles((current) => [file, ...current])}
                  onLink={(exit, target) => link(step.id, exit, target)}
                  onAddAfter={(exit, type) => addStep(type, { source: step.id, exit })}
                />
              ) : (
                <TriggerPanel
                  trigger={trigger}
                  reelUse={reelUse}
                  onChange={(next) => {
                    setTrigger(next);
                    setDirty(true);
                  }}
                />
              )}
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                {definition.nodes.length === 0 ? dict.builder.emptyCanvas : dict.builder.pickStep}
              </p>
              {issues.length === 0 ? (
                <p className="flex items-center gap-2 text-success">
                  <CheckCircle2 className="size-4 shrink-0" />
                  {dict.builder.noIssues}
                </p>
              ) : (
                <>
                  <h2 className="font-semibold">{dict.builder.issues}</h2>
                  <ul className="space-y-1">
                    {issues.map((issue) => {
                      const node = definition.nodes.find((n) => n.id === issue.nodeId);
                      return (
                        <li key={`${issue.nodeId}:${issue.code}`}>
                          <button
                            type="button"
                            className="w-full rounded-lg p-2 text-start hover:bg-secondary"
                            onClick={() => select(issue.nodeId ?? TRIGGER_ID)}
                          >
                            <span dir="auto" className="block text-xs font-medium text-muted-foreground">
                              {node ? stepLabel(node, dict, fileNames) : dict.trigger.title}
                            </span>
                            <IssueLine as="span" severity={issue.severity} text={dict.issues[issue.code]} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
    </LocaleDirection>
  );
}

function IssueLine({
  severity,
  text,
  as: Tag = "li",
}: {
  severity: "error" | "warning";
  text: string;
  as?: "li" | "span";
}) {
  const Icon = severity === "error" ? AlertCircle : AlertTriangle;
  return (
    <Tag className={`flex gap-2 text-xs ${severity === "error" ? "text-danger" : "text-warning"}`}>
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      {text}
    </Tag>
  );
}
