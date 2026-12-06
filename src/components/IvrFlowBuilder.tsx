import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GitBranch,
  Clock,
  ListChecks,
  FileText,
  Users,
  Save,
  Plus,
  Trash2,
  Power,
  Link2,
  Play,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  LocateFixed,
  LayoutGrid,
  Magnet,
  Copy,
  SlidersHorizontal,
  MessageSquare,
  Map as MapIcon,
} from 'lucide-react';
import { KeywordAiBotPanel } from './KeywordAiBotPanel';
import type { AgentTeam, FlowEdge, FlowNode, FlowNodeKind, IvrFlow } from '../types';

interface IvrFlowBuilderProps {
  flow: IvrFlow | null;
  onSaveFlow: (updated: IvrFlow) => Promise<void>;
  onTestFlowInSimulator: (keyword: string, flowDraft?: IvrFlow) => Promise<void>;
}

interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

const NODE_WIDTH = 224;
const NODE_HEIGHT = 104;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.4;
const GRID_SIZE = 24;

const NODE_META: Record<
  FlowNodeKind,
  { title: string; accent: string; chipBg: string; dotColor: string }
> = {
  trigger: {
    title: 'Keyword Trigger',
    accent: 'text-sky-700 dark:text-sky-300',
    chipBg: 'bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-300',
    dotColor: '#0284C7',
  },
  business_hours: {
    title: 'Business Hours',
    accent: 'text-amber-700 dark:text-amber-400',
    chipBg: 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400',
    dotColor: '#D97706',
  },
  interactive_buttons: {
    title: 'Reply Buttons (3)',
    accent: 'text-sky-700 dark:text-sky-300',
    chipBg: 'bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-300',
    dotColor: '#0EA5E9',
  },
  interactive_list: {
    title: 'List Menu (10)',
    accent: 'text-cyan-700',
    chipBg: 'bg-cyan-100 text-cyan-700',
    dotColor: '#0891B2',
  },
  send_document: {
    title: 'Send PDF Catalog',
    accent: 'text-emerald-700 dark:text-emerald-300',
    chipBg: 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300',
    dotColor: '#059669',
  },
  route_team: {
    title: 'Route to Team',
    accent: 'text-indigo-700 dark:text-indigo-300',
    chipBg: 'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300',
    dotColor: '#4F46E5',
  },
  send_text: {
    title: 'Send Text Reply',
    accent: 'text-slate-700 dark:text-slate-300',
    chipBg: 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300',
    dotColor: '#475569',
  },
};

const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export const IvrFlowBuilder: React.FC<IvrFlowBuilderProps> = ({
  flow,
  onSaveFlow,
  onTestFlowInSimulator,
}) => {
  const [draft, setDraft] = useState<IvrFlow | null>(flow);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    flow?.nodes[0]?.id || null
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [subTab, setSubTab] = useState<'canvas' | 'ai_bot'>('ai_bot');
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Unlimited Canvas Camera & UX states
  const [camera, setCamera] = useState<CameraState>({ x: 72, y: 72, zoom: 1 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [isPanning, setIsPanning] = useState(false);
  const [connectCursorWorld, setConnectCursorWorld] = useState<{ x: number; y: number } | null>(
    null
  );
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 1200,
    height: 680,
  });

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<CameraState>(camera);
  cameraRef.current = camera;

  const nodeDragRef = useRef<{
    nodeId: string;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const panDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originCamX: number;
    originCamY: number;
    moved: boolean;
  } | null>(null);

  // Touch pinch-to-zoom tracking
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    distance: number;
    midX: number;
    midY: number;
    camX: number;
    camY: number;
    zoom: number;
  } | null>(null);

  const hasAutoFittedRef = useRef(false);

  useEffect(() => {
    if (flow && (!draft || draft.id !== flow.id)) {
      setDraft(flow);
      setSelectedNodeId(flow.nodes[0]?.id || null);
      hasAutoFittedRef.current = false;
    }
  }, [flow, draft]);

  // Measure viewport container dynamically (handles resize + fullscreen toggle)
  useEffect(() => {
    if (subTab !== 'canvas') return;
    const el = canvasRef.current;
    if (!el) return;

    const updateSize = (): void => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [subTab, isFullscreen]);

  // Fit all nodes cleanly into the viewport
  const fitAllNodes = useCallback(
    (nodesToFit?: FlowNode[]) => {
      const list = nodesToFit ?? draft?.nodes ?? [];
      const el = canvasRef.current;
      const rect = el?.getBoundingClientRect();
      const vw = rect?.width || viewportSize.width || 1100;
      const vh = rect?.height || viewportSize.height || 620;

      if (list.length === 0) {
        setCamera({ x: Math.round(vw / 2), y: Math.round(vh / 2), zoom: 1 });
        return;
      }

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const n of list) {
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + NODE_WIDTH);
        maxY = Math.max(maxY, n.y + NODE_HEIGHT);
      }

      const contentW = Math.max(240, maxX - minX);
      const contentH = Math.max(160, maxY - minY);
      const pad = 96;
      const scaleX = (vw - pad * 2) / contentW;
      const scaleY = (vh - pad * 2) / contentH;
      const nextZoom = clampZoom(Math.min(scaleX, scaleY, 1.15));

      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;

      setCamera({
        x: Math.round(vw / 2 - centerX * nextZoom),
        y: Math.round(vh / 2 - centerY * nextZoom),
        zoom: Number(nextZoom.toFixed(3)),
      });
    },
    [draft?.nodes, viewportSize.height, viewportSize.width]
  );

  // Auto-fit once when entering Visual Canvas tab
  useEffect(() => {
    if (subTab === 'canvas' && draft && !hasAutoFittedRef.current) {
      hasAutoFittedRef.current = true;
      const id = window.requestAnimationFrame(() => fitAllNodes(draft.nodes));
      return () => window.cancelAnimationFrame(id);
    }
    return undefined;
  }, [subTab, draft, fitAllNodes]);

  // Smooth cursor-centered wheel zoom (non-passive so browser page doesn't scroll)
  useEffect(() => {
    if (subTab !== 'canvas') return;
    const el = canvasRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const pointerX = e.clientX - rect.left;
      const pointerY = e.clientY - rect.top;

      // Shift + scroll pans horizontally, otherwise zoom smoothly around cursor
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        setCamera((prev) => ({
          ...prev,
          x: prev.x - e.deltaY,
          y: prev.y - e.deltaX,
        }));
        return;
      }

      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.91;
      setCamera((prev) => {
        const nextZoom = clampZoom(prev.zoom * zoomFactor);
        const ratio = nextZoom / prev.zoom;
        const nextX = pointerX - (pointerX - prev.x) * ratio;
        const nextY = pointerY - (pointerY - prev.y) * ratio;
        return {
          x: nextX,
          y: nextY,
          zoom: Number(nextZoom.toFixed(4)),
        };
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [subTab, isFullscreen]);

  // Keyboard shortcuts while on Visual Canvas
  useEffect(() => {
    if (subTab !== 'canvas') return;

    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (connectFromId) {
          setConnectFromId(null);
          setConnectCursorWorld(null);
        } else if (inspectorOpen) {
          setInspectorOpen(false);
        } else if (isFullscreen) {
          setIsFullscreen(false);
        }
        return;
      }

      if (isEditingText) return;

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setCamera((prev) => {
          const cx = viewportSize.width / 2;
          const cy = viewportSize.height / 2;
          const nextZoom = clampZoom(prev.zoom * 1.18);
          const ratio = nextZoom / prev.zoom;
          return {
            x: cx - (cx - prev.x) * ratio,
            y: cy - (cy - prev.y) * ratio,
            zoom: Number(nextZoom.toFixed(3)),
          };
        });
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setCamera((prev) => {
          const cx = viewportSize.width / 2;
          const cy = viewportSize.height / 2;
          const nextZoom = clampZoom(prev.zoom / 1.18);
          const ratio = nextZoom / prev.zoom;
          return {
            x: cx - (cx - prev.x) * ratio,
            y: cy - (cy - prev.y) * ratio,
            zoom: Number(nextZoom.toFixed(3)),
          };
        });
      } else if (e.key === '0') {
        e.preventDefault();
        fitAllNodes();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [subTab, connectFromId, inspectorOpen, isFullscreen, viewportSize, fitAllNodes]);

  const minimapBounds = useMemo(() => {
    const nodes = draft?.nodes || [];
    const viewLeft = -camera.x / camera.zoom;
    const viewTop = -camera.y / camera.zoom;
    const viewRight = viewLeft + viewportSize.width / camera.zoom;
    const viewBottom = viewTop + viewportSize.height / camera.zoom;

    let minX = viewLeft;
    let minY = viewTop;
    let maxX = viewRight;
    let maxY = viewBottom;

    for (const n of nodes) {
      minX = Math.min(minX, n.x - 160);
      minY = Math.min(minY, n.y - 160);
      maxX = Math.max(maxX, n.x + NODE_WIDTH + 160);
      maxY = Math.max(maxY, n.y + NODE_HEIGHT + 160);
    }

    const width = Math.max(800, maxX - minX);
    const height = Math.max(500, maxY - minY);
    return { minX, minY, width, height, viewLeft, viewTop, viewRight, viewBottom };
  }, [draft?.nodes, camera.x, camera.y, camera.zoom, viewportSize.width, viewportSize.height]);

  if (!draft) {
    return (
      <div className="card-3d rounded-2xl p-10 text-center">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">Loading Visual IVR Canvas...</p>
      </div>
    );
  }

  const hasUnsavedChanges = Boolean(flow && JSON.stringify(draft) !== JSON.stringify(flow));
  const selectedNode = draft.nodes.find((n) => n.id === selectedNodeId) || null;

  const zoomAtCenter = (factor: number): void => {
    const cx = viewportSize.width / 2;
    const cy = viewportSize.height / 2;
    setCamera((prev) => {
      const nextZoom = clampZoom(prev.zoom * factor);
      const ratio = nextZoom / prev.zoom;
      return {
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
        zoom: Number(nextZoom.toFixed(3)),
      };
    });
  };

  const resetZoom100 = (): void => {
    const cx = viewportSize.width / 2;
    const cy = viewportSize.height / 2;
    setCamera((prev) => {
      const ratio = 1 / prev.zoom;
      return {
        x: Math.round(cx - (cx - prev.x) * ratio),
        y: Math.round(cy - (cy - prev.y) * ratio),
        zoom: 1,
      };
    });
  };

  // Auto-arrange all nodes into a clean left-to-right tree layout
  const handleAutoArrange = (): void => {
    const nodes = draft.nodes;
    if (nodes.length === 0) return;

    const outgoing = new Map<string, string[]>();
    const incomingCount = new Map<string, number>();
    for (const n of nodes) {
      outgoing.set(n.id, []);
      incomingCount.set(n.id, 0);
    }
    for (const e of draft.edges) {
      if (outgoing.has(e.source) && incomingCount.has(e.target)) {
        outgoing.get(e.source)!.push(e.target);
        incomingCount.set(e.target, (incomingCount.get(e.target) || 0) + 1);
      }
    }

    const roots = nodes.filter((n) => (incomingCount.get(n.id) || 0) === 0);
    const queue: Array<{ id: string; depth: number }> = (roots.length > 0 ? roots : [nodes[0]]).map(
      (r) => ({ id: r.id, depth: 0 })
    );
    const depthMap = new Map<string, number>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (depthMap.has(current.id)) continue;
      depthMap.set(current.id, current.depth);
      for (const nextId of outgoing.get(current.id) || []) {
        if (!depthMap.has(nextId)) {
          queue.push({ id: nextId, depth: current.depth + 1 });
        }
      }
    }

    // Place disconnected nodes cleanly in subsequent column
    let maxDepth = 0;
    for (const d of depthMap.values()) maxDepth = Math.max(maxDepth, d);
    for (const n of nodes) {
      if (!depthMap.has(n.id)) {
        depthMap.set(n.id, maxDepth + 1);
      }
    }

    const columns = new Map<number, FlowNode[]>();
    for (const n of nodes) {
      const d = depthMap.get(n.id) || 0;
      const col = columns.get(d) || [];
      col.push(n);
      columns.set(d, col);
    }

    const colSpacing = 310;
    const rowSpacing = 156;
    const posMap = new Map<string, { x: number; y: number }>();

    for (const [depth, colNodes] of columns.entries()) {
      const totalH = (colNodes.length - 1) * rowSpacing;
      colNodes.forEach((n, idx) => {
        posMap.set(n.id, {
          x: Math.round(80 + depth * colSpacing),
          y: Math.round(240 - totalH / 2 + idx * rowSpacing),
        });
      });
    }

    const arrangedNodes = nodes.map((n) => {
      const pos = posMap.get(n.id);
      return pos ? { ...n, x: pos.x, y: pos.y } : n;
    });

    setDraft({ ...draft, nodes: arrangedNodes });
    window.requestAnimationFrame(() => fitAllNodes(arrangedNodes));
  };

  // Pointer handlers for Infinite Background Pan + Pinch-to-Zoom + Live Connection Line
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest('[data-canvas-ui="true"]')) return;

    activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger touch pinch start
    if (activeTouchesRef.current.size === 2) {
      const pts = Array.from(activeTouchesRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const rect = canvasRef.current?.getBoundingClientRect();
      if (rect && dist > 10) {
        panDragRef.current = null;
        pinchStartRef.current = {
          distance: dist,
          midX: (pts[0].x + pts[1].x) / 2 - rect.left,
          midY: (pts[0].y + pts[1].y) / 2 - rect.top,
          camX: cameraRef.current.x,
          camY: cameraRef.current.y,
          zoom: cameraRef.current.zoom,
        };
      }
      return;
    }

    // Left or middle button starts infinite pan
    if (e.button !== 0 && e.button !== 1) return;

    panDragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originCamX: cameraRef.current.x,
      originCamY: cameraRef.current.y,
      moved: false,
    };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    // Update live connection preview line in world space
    if (connectFromId && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const cam = cameraRef.current;
      setConnectCursorWorld({
        x: (e.clientX - rect.left - cam.x) / cam.zoom,
        y: (e.clientY - rect.top - cam.y) / cam.zoom,
      });
    }

    if (activeTouchesRef.current.has(e.pointerId)) {
      activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Handle 2-finger pinch zoom
    if (activeTouchesRef.current.size === 2 && pinchStartRef.current && canvasRef.current) {
      const pts = Array.from(activeTouchesRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const rect = canvasRef.current.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      const start = pinchStartRef.current;
      const nextZoom = clampZoom(start.zoom * (dist / start.distance));
      const ratio = nextZoom / start.zoom;
      setCamera({
        x: midX - (start.midX - start.camX) * ratio,
        y: midY - (start.midY - start.camY) * ratio,
        zoom: Number(nextZoom.toFixed(4)),
      });
      return;
    }

    // Handle infinite pan
    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - panDragRef.current.startClientX;
      const dy = e.clientY - panDragRef.current.startClientY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        panDragRef.current.moved = true;
      }
      setCamera((prev) => ({
        ...prev,
        x: panDragRef.current ? panDragRef.current.originCamX + dx : prev.x,
        y: panDragRef.current ? panDragRef.current.originCamY + dy : prev.y,
      }));
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      pinchStartRef.current = null;
    }

    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const wasClick = !panDragRef.current.moved;
      panDragRef.current = null;
      setIsPanning(false);
      if (wasClick) {
        if (connectFromId) {
          setConnectFromId(null);
          setConnectCursorWorld(null);
        } else {
          setInspectorOpen(false);
        }
      }
    }
  };

  // Unlimited Node Dragging (Zero bounds clamping!)
  const handlePointerDownNode = (
    e: React.PointerEvent<HTMLDivElement>,
    node: FlowNode
  ): void => {
    e.stopPropagation();

    if (connectFromId && connectFromId !== node.id) {
      const exists = draft.edges.some(
        (ed) => ed.source === connectFromId && ed.target === node.id
      );
      if (!exists) {
        const newEdge: FlowEdge = {
          id: `edge_${Date.now()}`,
          source: connectFromId,
          target: node.id,
          conditionLabel: 'Next',
        };
        setDraft({ ...draft, edges: [...draft.edges, newEdge] });
      }
      setConnectFromId(null);
      setConnectCursorWorld(null);
      return;
    }

    setSelectedNodeId(node.id);
    nodeDragRef.current = {
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: node.x,
      originY: node.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMoveNode = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!nodeDragRef.current) return;
    e.stopPropagation();

    const dxScreen = e.clientX - nodeDragRef.current.startClientX;
    const dyScreen = e.clientY - nodeDragRef.current.startClientY;
    if (Math.abs(dxScreen) > 3 || Math.abs(dyScreen) > 3) {
      nodeDragRef.current.moved = true;
    }

    const zoom = cameraRef.current.zoom || 1;
    let nextX = nodeDragRef.current.originX + dxScreen / zoom;
    let nextY = nodeDragRef.current.originY + dyScreen / zoom;

    if (snapToGrid) {
      nextX = Math.round(nextX / GRID_SIZE) * GRID_SIZE;
      nextY = Math.round(nextY / GRID_SIZE) * GRID_SIZE;
    } else {
      nextX = Math.round(nextX);
      nextY = Math.round(nextY);
    }

    const movingId = nodeDragRef.current.nodeId;
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === movingId ? { ...n, x: nextX, y: nextY } : n)),
      };
    });
  };

  const handlePointerUpNode = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!nodeDragRef.current) return;
    e.stopPropagation();
    const wasClick = !nodeDragRef.current.moved;
    nodeDragRef.current = null;
    if (wasClick) {
      setInspectorOpen(true);
    }
  };

  // Spawn new nodes right in the center of the current infinite viewport
  const handleAddNode = (kind: FlowNodeKind): void => {
    const id = `node_${Date.now()}`;
    const cam = cameraRef.current;
    const centerWorldX = (viewportSize.width / 2 - cam.x) / cam.zoom - NODE_WIDTH / 2;
    const centerWorldY = (viewportSize.height / 2 - cam.y) / cam.zoom - NODE_HEIGHT / 2;
    const jitter = (draft.nodes.length % 5) * 28 - 56;
    const spawnX = snapToGrid
      ? Math.round((centerWorldX + jitter) / GRID_SIZE) * GRID_SIZE
      : Math.round(centerWorldX + jitter);
    const spawnY = snapToGrid
      ? Math.round((centerWorldY + jitter) / GRID_SIZE) * GRID_SIZE
      : Math.round(centerWorldY + jitter);

    const newNode: FlowNode = {
      id,
      kind,
      label: NODE_META[kind].title,
      x: spawnX,
      y: spawnY,
      config:
        kind === 'interactive_buttons'
          ? {
              bodyText: 'Choose an option below:',
              buttons: [
                { id: 'opt_1', title: '1. Sales' },
                { id: 'opt_2', title: '2. Support' },
              ],
            }
          : kind === 'interactive_list'
          ? {
              bodyText: 'Select a topic from our interactive list menu:',
              listButtonText: 'Open Menu',
              listRows: [
                { id: 'row_1', title: 'Pricing & Quotes', description: 'Enterprise plans' },
                { id: 'row_2', title: 'Technical Help', description: 'Webhook & API support' },
              ],
            }
          : kind === 'send_document'
          ? {
              documentName: 'Product_Catalog.pdf',
              documentUrl:
                'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
              bodyText: 'Here is our latest catalog PDF.',
            }
          : kind === 'route_team'
          ? { targetTeam: 'Sales', bodyText: 'Routing your chat to our Sales team...' }
          : { bodyText: 'Thank you for contacting us.' },
    };

    setDraft({ ...draft, nodes: [...draft.nodes, newNode] });
    setSelectedNodeId(id);
    setInspectorOpen(true);
  };

  const handleDuplicateNode = (node: FlowNode): void => {
    const id = `node_${Date.now()}`;
    const copy: FlowNode = {
      ...node,
      id,
      label: `${node.label} (Copy)`,
      x: node.x + 48,
      y: node.y + 48,
      config: JSON.parse(JSON.stringify(node.config)),
    };
    setDraft({ ...draft, nodes: [...draft.nodes, copy] });
    setSelectedNodeId(id);
    setInspectorOpen(true);
  };

  const handleDeleteNode = (nodeId: string): void => {
    setDraft({
      ...draft,
      nodes: draft.nodes.filter((n) => n.id !== nodeId),
      edges: draft.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
    });
    if (selectedNodeId === nodeId) {
      setSelectedNodeId(null);
      setInspectorOpen(false);
    }
  };

  const handleDeleteEdge = (edgeId: string): void => {
    setDraft({
      ...draft,
      edges: draft.edges.filter((ed) => ed.id !== edgeId),
    });
  };

  const updateSelectedNode = (updater: (node: FlowNode) => FlowNode): void => {
    if (!selectedNode) return;
    setDraft({
      ...draft,
      nodes: draft.nodes.map((n) => (n.id === selectedNode.id ? updater(n) : n)),
    });
  };

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    try {
      await onSaveFlow(draft);
    } finally {
      setSaving(false);
    }
  };

  const handleTestWithCurrentDraft = async (keyword: string): Promise<void> => {
    if (hasUnsavedChanges) {
      await handleSave();
    }
    await onTestFlowInSimulator(keyword, draft);
  };

  const renderNodeIcon = (kind: FlowNodeKind): React.ReactNode => {
    switch (kind) {
      case 'business_hours':
        return <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />;
      case 'interactive_buttons':
      case 'interactive_list':
        return <ListChecks className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />;
      case 'send_document':
        return <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />;
      case 'route_team':
        return <Users className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />;
      case 'send_text':
        return <MessageSquare className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />;
      default:
        return <GitBranch className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />;
    }
  };

  // Handle clicking on the minimap to jump smoothly to that world coordinate
  const handleMinimapClick = (e: React.MouseEvent<SVGSVGElement>): void => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const targetWorldX = minimapBounds.minX + relX * minimapBounds.width;
    const targetWorldY = minimapBounds.minY + relY * minimapBounds.height;

    setCamera((prev) => ({
      ...prev,
      x: Math.round(viewportSize.width / 2 - targetWorldX * prev.zoom),
      y: Math.round(viewportSize.height / 2 - targetWorldY * prev.zoom),
    }));
  };

  // Infinite dot grid dynamically synced with camera pan & zoom
  const minorGridPx = Math.max(8, GRID_SIZE * camera.zoom);
  const majorGridPx = minorGridPx * 5;
  const centerWorldCoords = {
    x: Math.round((viewportSize.width / 2 - camera.x) / camera.zoom),
    y: Math.round((viewportSize.height / 2 - camera.y) / camera.zoom),
  };

  const connectSourceNode = connectFromId
    ? draft.nodes.find((n) => n.id === connectFromId) || null
    : null;

  const wrapperClass =
    subTab === 'canvas' && isFullscreen
      ? 'fixed inset-0 z-50 bg-[#F4F8FC] dark:bg-[#0B1222] flex flex-col p-2.5 sm:p-3 gap-2.5'
      : 'h-full flex flex-col gap-3';

  return (
    <div className={wrapperClass}>
      {/* Top Flow Toolbar */}
      <div className="card-3d rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <input
            type="text"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="text-sm font-bold text-slate-900 dark:text-slate-100 bg-transparent border-b border-transparent hover:border-[#DCE6F2] focus:border-sky-500 focus:outline-none py-0.5 max-w-[200px] sm:max-w-[260px]"
          />
          <button
            type="button"
            onClick={() => setDraft({ ...draft, enabled: !draft.enabled })}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap ${
              draft.enabled ? 'btn-4d-emerald' : 'btn-4d-white text-slate-500 dark:text-slate-400'
            }`}
          >
            <Power className="w-3 h-3" />
            {draft.enabled ? 'Automation Active' : 'Paused'}
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="segmented-3d-track inline-flex p-1 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setIsFullscreen(false);
                setSubTab('ai_bot');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
                subTab === 'ai_bot' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Greeting, Keywords &amp; AI Bot
            </button>
            <button
              type="button"
              onClick={() => setSubTab('canvas')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
                subTab === 'canvas' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Visual IVR Canvas
            </button>
          </div>

          {subTab === 'canvas' && (
            <>
              <button
                type="button"
                onClick={() => void handleTestWithCurrentDraft(draft.triggerKeywords[0] || 'hi')}
                className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                Test Trigger
              </button>

              <button
                type="button"
                onClick={() => setIsFullscreen((prev) => !prev)}
                className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 rounded-xl cursor-pointer whitespace-nowrap"
                title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Expand Unlimited Fullscreen Canvas'}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    Exit Fullscreen
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    Full Page
                  </>
                )}
              </button>
            </>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold disabled:opacity-50 rounded-xl cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : hasUnsavedChanges ? 'Save & Publish*' : 'Save & Publish'}
          </button>
        </div>
      </div>

      {subTab === 'ai_bot' ? (
        <div className="flex-1 min-h-0 animate-tab-enter flex flex-col">
          <KeywordAiBotPanel
            draft={draft}
            onChangeDraft={setDraft}
            onTestInSimulator={handleTestWithCurrentDraft}
            hasUnsavedChanges={hasUnsavedChanges}
            saving={saving}
            onSave={handleSave}
          />
        </div>
      ) : (
        /* Full-Page Unlimited Pan & Zoom Canvas */
        <div
          ref={canvasRef}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={handleCanvasPointerUp}
          className={`relative flex-1 min-h-[540px] w-full rounded-2xl border border-[#D4E2F2] dark:border-slate-800 bg-[#F8FBFF] dark:bg-[#070B14] overflow-hidden select-none touch-none shadow-[inset_0_2px_12px_rgba(15,23,42,0.04)] dark:shadow-[inset_0_3px_14px_rgba(0,0,0,0.65)] animate-tab-enter ${
            isPanning ? 'cursor-grabbing' : connectFromId ? 'cursor-crosshair' : 'cursor-grab'
          }`}
          style={{
            backgroundImage: `
              radial-gradient(circle, rgba(14, 165, 233, 0.26) 1.35px, transparent 1.35px),
              radial-gradient(circle, rgba(148, 163, 184, 0.34) 1px, transparent 1px)
            `,
            backgroundSize: `${majorGridPx}px ${majorGridPx}px, ${minorGridPx}px ${minorGridPx}px`,
            backgroundPosition: `${camera.x}px ${camera.y}px, ${camera.x}px ${camera.y}px`,
          }}
        >
          {/* Floating Top-Left Add Node Palette */}
          <div
            data-canvas-ui="true"
            className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-1.5 bg-white/92 dark:bg-[#11192A]/92 backdrop-blur-md border border-[#D7E4F3] dark:border-slate-700/80 rounded-2xl p-1.5 shadow-[0_8px_24px_-8px_rgba(15,23,42,0.16)] max-w-[calc(100%-24px)]"
          >
            <span className="px-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 hidden sm:inline">
              Add Node
            </span>
            <button
              type="button"
              onClick={() => handleAddNode('interactive_buttons')}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              Buttons
            </button>
            <button
              type="button"
              onClick={() => handleAddNode('interactive_list')}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-cyan-600" />
              List Menu
            </button>
            <button
              type="button"
              onClick={() => handleAddNode('send_text')}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
              Text Reply
            </button>
            <button
              type="button"
              onClick={() => handleAddNode('send_document')}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              PDF Catalog
            </button>
            <button
              type="button"
              onClick={() => handleAddNode('route_team')}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              Route Team
            </button>

            {selectedNode && !inspectorOpen && (
              <button
                type="button"
                onClick={() => setInspectorOpen(true)}
                className="btn-4d-primary inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-xl cursor-pointer whitespace-nowrap ml-0.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Edit Node
              </button>
            )}
          </div>

          {/* Connection Mode Banner */}
          {connectFromId && (
            <div
              data-canvas-ui="true"
              className="absolute top-16 left-3 z-20 inline-flex items-center gap-2.5 px-3.5 py-1.5 btn-4d-primary text-xs font-semibold rounded-xl shadow-lg"
            >
              <span>Click any target node to connect arrow</span>
              <button
                type="button"
                onClick={() => {
                  setConnectFromId(null);
                  setConnectCursorWorld(null);
                }}
                className="underline cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          {/* INFINITE WORLD TRANSFORM LAYER (Unlimited X & Y coordinates) */}
          <div
            style={{
              transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`,
              transformOrigin: '0 0',
            }}
            className="absolute top-0 left-0 will-change-transform"
          >
            {/* Unlimited Overflow-Visible SVG Edges Layer */}
            <svg className="overflow-visible absolute top-0 left-0 w-1 h-1 pointer-events-none">
              <defs>
                <marker
                  id="ivr-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#0284C7" />
                </marker>
              </defs>

              {draft.edges.map((edge) => {
                const src = draft.nodes.find((n) => n.id === edge.source);
                const dst = draft.nodes.find((n) => n.id === edge.target);
                if (!src || !dst) return null;
                const x1 = src.x + NODE_WIDTH;
                const y1 = src.y + 46;
                const x2 = dst.x;
                const y2 = dst.y + 46;
                const dx = Math.max(60, Math.abs(x2 - x1) * 0.45);
                const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2;
                const isRelated =
                  selectedNodeId === edge.source || selectedNodeId === edge.target;

                return (
                  <g key={edge.id} className="group">
                    <path
                      d={pathD}
                      fill="none"
                      stroke={isRelated ? '#0284C7' : '#38BDF8'}
                      strokeWidth={isRelated ? 2.6 : 2}
                      strokeOpacity={isRelated ? 0.95 : 0.72}
                      markerEnd="url(#ivr-arrow)"
                    />
                    <circle cx={x1} cy={y1} r="4" fill="#0284C7" />
                    {edge.conditionLabel && (
                      <g transform={`translate(${midX}, ${midY - 12})`}>
                        <rect
                          x="-28"
                          y="-10"
                          width="56"
                          height="18"
                          rx="9"
                          fill="#FFFFFF"
                          stroke="#BAE6FD"
                          strokeWidth="1"
                        />
                        <text
                          x="0"
                          y="2"
                          textAnchor="middle"
                          className="fill-sky-800 text-[10px] font-semibold"
                        >
                          {edge.conditionLabel}
                        </text>
                      </g>
                    )}
                    {/* Clickable delete edge badge */}
                    <g
                      transform={`translate(${midX}, ${midY + 10})`}
                      className="pointer-events-auto cursor-pointer opacity-75 hover:opacity-100"
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onClick={() => handleDeleteEdge(edge.id)}
                    >
                      <title>Click to remove connection</title>
                      <circle r="8" fill="#FFFFFF" stroke="#FCA5A5" strokeWidth="1.2" />
                      <path
                        d="M -3 -3 L 3 3 M 3 -3 L -3 3"
                        stroke="#EF4444"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </g>
                  </g>
                );
              })}

              {/* Live Connection Preview Line */}
              {connectSourceNode && connectCursorWorld && (
                <path
                  d={`M ${connectSourceNode.x + NODE_WIDTH} ${connectSourceNode.y + 46} C ${
                    connectSourceNode.x + NODE_WIDTH + 80
                  } ${connectSourceNode.y + 46}, ${connectCursorWorld.x - 80} ${
                    connectCursorWorld.y
                  }, ${connectCursorWorld.x} ${connectCursorWorld.y}`}
                  fill="none"
                  stroke="#0284C7"
                  strokeWidth="2.2"
                  strokeDasharray="6 5"
                />
              )}
            </svg>

            {/* Draggable Flow Nodes (Zero Boundary Clamping) */}
            {draft.nodes.map((node) => {
              const isSelected = node.id === selectedNodeId;
              const isConnectSource = node.id === connectFromId;
              return (
                <div
                  key={node.id}
                  onPointerDown={(e) => handlePointerDownNode(e, node)}
                  onPointerMove={handlePointerMoveNode}
                  onPointerUp={handlePointerUpNode}
                  onPointerCancel={handlePointerUpNode}
                  style={{
                    width: `${NODE_WIDTH}px`,
                    transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
                  }}
                  className={`absolute top-0 left-0 rounded-2xl cursor-grab active:cursor-grabbing transition-shadow ${
                    isConnectSource
                      ? 'bg-sky-50 dark:bg-sky-950/45 border-2 border-sky-500 shadow-[0_0_0_4px_rgba(14,165,233,0.22)] z-20'
                      : isSelected
                      ? 'bg-gradient-to-b from-white dark:from-[#162036] to-[#F2F9FF] border-2 border-sky-500 shadow-[inset_0_1.5px_0_#fff,0_6px_0_#B9DDFB,0_18px_32px_-12px_rgba(2,132,199,0.35)] z-10'
                      : 'card-3d hover:border-sky-300 dark:hover:border-sky-500/50'
                  }`}
                >
                  {/* Left Input Anchor Dot */}
                  <span
                    className="absolute -left-2 top-[40px] w-3.5 h-3.5 rounded-full bg-white dark:bg-[#11192A] border-2 border-sky-500 shadow-sm pointer-events-none"
                    aria-hidden="true"
                  />
                  {/* Right Output Anchor Button */}
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      setConnectFromId(node.id);
                      setConnectCursorWorld({ x: node.x + NODE_WIDTH + 60, y: node.y + 46 });
                    }}
                    title="Connect from this node"
                    className="absolute -right-2.5 top-[37px] w-5 h-5 rounded-full bg-sky-600 hover:bg-sky-500 text-white border-2 border-white shadow-md flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>

                  <div className="px-3 py-2 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between gap-1.5 bg-white/90 dark:bg-[#11192A]/90 rounded-t-2xl">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {renderNodeIcon(node.kind)}
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {node.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => {
                          setConnectFromId(node.id);
                          setConnectCursorWorld({ x: node.x + NODE_WIDTH + 60, y: node.y + 46 });
                        }}
                        className="btn-4d-icon p-1 text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300 rounded-lg cursor-pointer"
                        title="Connect to another node"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => handleDuplicateNode(node)}
                        className="btn-4d-icon p-1 text-slate-500 dark:text-slate-400 hover:text-indigo-600 rounded-lg cursor-pointer"
                        title="Duplicate node"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  <div className="p-3 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
                    {node.kind === 'trigger' && (
                      <p className="font-mono text-slate-700 dark:text-slate-300 truncate">
                        {(node.config.keywords || draft.triggerKeywords).join(', ')}
                      </p>
                    )}
                    {node.kind === 'business_hours' && (
                      <p className="font-mono tabular-nums text-amber-800 dark:text-amber-300">
                        {draft.businessHours.startHour} – {draft.businessHours.endHour}{' '}
                        {draft.businessHours.enabled ? '(Active)' : '(Always Open)'}
                      </p>
                    )}
                    {node.kind === 'interactive_buttons' && (
                      <div className="space-y-1">
                        <p className="line-clamp-2 text-slate-600 dark:text-slate-400">{node.config.bodyText}</p>
                        <p className="text-[10px] font-semibold text-sky-700 dark:text-sky-300 truncate">
                          {(node.config.buttons || []).map((b) => b.title).join(' · ')}
                        </p>
                      </div>
                    )}
                    {node.kind === 'interactive_list' && (
                      <p className="line-clamp-2 text-slate-600 dark:text-slate-400">
                        {node.config.listButtonText || 'Menu'} ({node.config.listRows?.length || 0}{' '}
                        options)
                      </p>
                    )}
                    {node.kind === 'send_document' && (
                      <p className="font-mono text-emerald-700 dark:text-emerald-300 truncate">
                        {node.config.documentName || 'Catalog.pdf'}
                      </p>
                    )}
                    {node.kind === 'route_team' && (
                      <p className="font-semibold text-indigo-700 dark:text-indigo-300">
                        Assign to {node.config.targetTeam || 'Sales'} Team
                      </p>
                    )}
                    {node.kind === 'send_text' && (
                      <p className="line-clamp-2">{node.config.bodyText}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Floating Bottom-Left Infinite Canvas Controls Dock */}
          <div
            data-canvas-ui="true"
            className="absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-1 bg-white/92 dark:bg-[#11192A]/92 backdrop-blur-md border border-[#D7E4F3] dark:border-slate-700/80 rounded-2xl p-1.5 shadow-[0_8px_24px_-8px_rgba(15,23,42,0.18)]"
          >
            <button
              type="button"
              onClick={() => zoomAtCenter(1 / 1.18)}
              className="btn-4d-icon p-1.5 text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 rounded-xl cursor-pointer"
              title="Zoom Out (-)"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={resetZoom100}
              className="px-2 py-1 text-[11px] font-mono font-bold tabular-nums text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 rounded-lg cursor-pointer min-w-[46px] text-center"
              title="Reset zoom to 100%"
            >
              {Math.round(camera.zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => zoomAtCenter(1.18)}
              className="btn-4d-icon p-1.5 text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 rounded-xl cursor-pointer"
              title="Zoom In (+)"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-4 bg-slate-200 mx-0.5" />

            <button
              type="button"
              onClick={() => fitAllNodes()}
              className="btn-4d-icon inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 rounded-xl cursor-pointer"
              title="Fit all nodes in view (0)"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Fit View</span>
            </button>

            <button
              type="button"
              onClick={handleAutoArrange}
              className="btn-4d-icon inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:text-indigo-700 rounded-xl cursor-pointer"
              title="Auto-arrange flow layout"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Tidy</span>
            </button>

            <button
              type="button"
              onClick={() => setSnapToGrid((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold rounded-xl cursor-pointer border transition-colors ${
                snapToGrid
                  ? 'bg-sky-50 dark:bg-sky-950/45 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/35'
                  : 'bg-white dark:bg-[#11192A] text-slate-500 dark:text-slate-400 border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
              title="Toggle snap-to-grid"
            >
              <Magnet className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Snap</span>
            </button>

            <button
              type="button"
              onClick={() => setShowMinimap((prev) => !prev)}
              className={`hidden sm:inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold rounded-xl cursor-pointer border transition-colors ${
                showMinimap
                  ? 'bg-indigo-50 dark:bg-indigo-950/45 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/40'
                  : 'bg-white dark:bg-[#11192A] text-slate-500 dark:text-slate-400 border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
              title="Toggle Mini-Map"
            >
              <MapIcon className="w-3.5 h-3.5" />
            </button>

            <span className="hidden xl:inline-block px-2 text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
              X:{centerWorldCoords.x} Y:{centerWorldCoords.y} · {draft.nodes.length} nodes
            </span>
          </div>

          {/* Floating Bottom-Right Interactive Mini-Map */}
          {showMinimap && !inspectorOpen && (
            <div
              data-canvas-ui="true"
              className="hidden sm:block absolute bottom-3 right-3 z-20 bg-white/92 dark:bg-[#11192A]/92 backdrop-blur-md border border-[#D7E4F3] dark:border-slate-700/80 rounded-2xl p-2 shadow-[0_8px_24px_-8px_rgba(15,23,42,0.16)]"
            >
              <div className="flex items-center justify-between mb-1 px-0.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Infinite Map
                </span>
                <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">Click to jump</span>
              </div>
              <svg
                width={176}
                height={110}
                viewBox={`${minimapBounds.minX} ${minimapBounds.minY} ${minimapBounds.width} ${minimapBounds.height}`}
                onClick={handleMinimapClick}
                className="bg-[#F4F8FD] rounded-xl border border-[#E2ECF7] cursor-pointer block"
              >
                {draft.edges.map((ed) => {
                  const s = draft.nodes.find((n) => n.id === ed.source);
                  const t = draft.nodes.find((n) => n.id === ed.target);
                  if (!s || !t) return null;
                  return (
                    <line
                      key={ed.id}
                      x1={s.x + NODE_WIDTH / 2}
                      y1={s.y + NODE_HEIGHT / 2}
                      x2={t.x + NODE_WIDTH / 2}
                      y2={t.y + NODE_HEIGHT / 2}
                      stroke="#94A3B8"
                      strokeWidth={Math.max(8, minimapBounds.width * 0.008)}
                    />
                  );
                })}
                {draft.nodes.map((n) => (
                  <rect
                    key={n.id}
                    x={n.x}
                    y={n.y}
                    width={NODE_WIDTH}
                    height={NODE_HEIGHT}
                    rx={24}
                    fill={
                      n.id === selectedNodeId
                        ? '#0284C7'
                        : NODE_META[n.kind]?.dotColor || '#64748B'
                    }
                    fillOpacity={n.id === selectedNodeId ? 1 : 0.78}
                  />
                ))}
                {/* Current Viewport Frame */}
                <rect
                  x={minimapBounds.viewLeft}
                  y={minimapBounds.viewTop}
                  width={minimapBounds.viewRight - minimapBounds.viewLeft}
                  height={minimapBounds.viewBottom - minimapBounds.viewTop}
                  fill="rgba(14, 165, 233, 0.1)"
                  stroke="#0284C7"
                  strokeWidth={Math.max(10, minimapBounds.width * 0.012)}
                />
              </svg>
            </div>
          )}

          {/* Floating Collapsible Right Node Inspector Drawer */}
          {inspectorOpen && selectedNode && (
            <aside
              data-canvas-ui="true"
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute top-3 right-3 bottom-3 z-30 w-[330px] max-w-[calc(100%-24px)] bg-white/96 dark:bg-[#11192A]/95 backdrop-blur-md border border-[#D4E2F2] dark:border-slate-700/80 rounded-2xl p-4 overflow-y-auto space-y-4 shadow-[0_18px_40px_-14px_rgba(15,23,42,0.28)] dark:shadow-[0_24px_48px_-14px_rgba(0,0,0,0.85)]"
            >
              <div className="flex items-center justify-between pb-3 border-b border-[#E6EDF6] dark:border-slate-800/80">
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Node Configuration</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {NODE_META[selectedNode.kind].title} · ({selectedNode.x}, {selectedNode.y})
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleDuplicateNode(selectedNode)}
                    className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 hover:text-indigo-600 rounded-lg cursor-pointer"
                    title="Duplicate node"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  {selectedNode.kind !== 'trigger' && (
                    <button
                      type="button"
                      onClick={() => handleDeleteNode(selectedNode.id)}
                      className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer"
                      title="Delete node"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectorOpen(false)}
                    className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-lg cursor-pointer"
                    title="Close panel (full canvas)"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Node Label
                  </label>
                  <input
                    type="text"
                    value={selectedNode.label}
                    onChange={(e) =>
                      updateSelectedNode((n) => ({ ...n, label: e.target.value }))
                    }
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  />
                </div>

                {selectedNode.kind === 'trigger' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Trigger Keywords (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={draft.triggerKeywords.join(', ')}
                      onChange={(e) => {
                        const list = e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        setDraft({ ...draft, triggerKeywords: list });
                        updateSelectedNode((n) => ({
                          ...n,
                          config: { ...n.config, keywords: list },
                        }));
                      }}
                      className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                    />
                  </div>
                )}

                {selectedNode.kind === 'business_hours' && (
                  <div className="space-y-3">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={draft.businessHours.enabled}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            businessHours: {
                              ...draft.businessHours,
                              enabled: e.target.checked,
                            },
                          })
                        }
                        className="accent-sky-600"
                      />
                      Enforce Working Hours Auto-Responder
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Open Time</label>
                        <input
                          type="time"
                          value={draft.businessHours.startHour}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              businessHours: {
                                ...draft.businessHours,
                                startHour: e.target.value,
                              },
                            })
                          }
                          className="input-3d w-full px-2.5 py-1.5 text-xs font-mono rounded-xl"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Close Time</label>
                        <input
                          type="time"
                          value={draft.businessHours.endHour}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              businessHours: {
                                ...draft.businessHours,
                                endHour: e.target.value,
                              },
                            })
                          }
                          className="input-3d w-full px-2.5 py-1.5 text-xs font-mono rounded-xl"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Out of Office Auto-Reply
                      </label>
                      <textarea
                        rows={3}
                        value={draft.outOfOfficeMessage}
                        onChange={(e) =>
                          setDraft({ ...draft, outOfOfficeMessage: e.target.value })
                        }
                        className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                      />
                    </div>
                  </div>
                )}

                {(selectedNode.kind === 'interactive_buttons' ||
                  selectedNode.kind === 'interactive_list' ||
                  selectedNode.kind === 'send_document' ||
                  selectedNode.kind === 'route_team' ||
                  selectedNode.kind === 'send_text') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Message Body
                    </label>
                    <textarea
                      rows={3}
                      value={selectedNode.config.bodyText || ''}
                      onChange={(e) =>
                        updateSelectedNode((n) => ({
                          ...n,
                          config: { ...n.config, bodyText: e.target.value },
                        }))
                      }
                      className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                    />
                  </div>
                )}

                {selectedNode.kind === 'interactive_buttons' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Reply Buttons (Meta max 3)
                      </label>
                      {(selectedNode.config.buttons?.length || 0) < 3 && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                buttons: [
                                  ...(n.config.buttons || []),
                                  { id: `opt_${Date.now()}`, title: 'New Option' },
                                ],
                              },
                            }))
                          }
                          className="btn-4d-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
                        >
                          + Add Button
                        </button>
                      )}
                    </div>
                    {(selectedNode.config.buttons || []).map((btn, idx) => (
                      <input
                        key={btn.id}
                        type="text"
                        maxLength={20}
                        value={btn.title}
                        onChange={(e) =>
                          updateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...n.config,
                              buttons: (n.config.buttons || []).map((b, i) =>
                                i === idx ? { ...b, title: e.target.value } : b
                              ),
                            },
                          }))
                        }
                        className="input-3d w-full px-3 py-1.5 text-xs rounded-xl"
                      />
                    ))}
                  </div>
                )}

                {selectedNode.kind === 'interactive_list' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        List Menu Rows (Meta max 10)
                      </label>
                      {(selectedNode.config.listRows?.length || 0) < 10 && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...n.config,
                                listRows: [
                                  ...(n.config.listRows || []),
                                  { id: `row_${Date.now()}`, title: 'Menu Option', description: '' },
                                ],
                              },
                            }))
                          }
                          className="btn-4d-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
                        >
                          + Add Row
                        </button>
                      )}
                    </div>
                    {(selectedNode.config.listRows || []).map((row, idx) => (
                      <input
                        key={row.id}
                        type="text"
                        maxLength={24}
                        value={row.title}
                        onChange={(e) =>
                          updateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...n.config,
                              listRows: (n.config.listRows || []).map((r, i) =>
                                i === idx ? { ...r, title: e.target.value } : r
                              ),
                            },
                          }))
                        }
                        className="input-3d w-full px-3 py-1.5 text-xs rounded-xl"
                      />
                    ))}
                  </div>
                )}

                {selectedNode.kind === 'send_document' && (
                  <div className="space-y-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        PDF Filename
                      </label>
                      <input
                        type="text"
                        value={selectedNode.config.documentName || ''}
                        onChange={(e) =>
                          updateSelectedNode((n) => ({
                            ...n,
                            config: { ...n.config, documentName: e.target.value },
                          }))
                        }
                        className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Public HTTPS PDF URL
                      </label>
                      <input
                        type="url"
                        value={selectedNode.config.documentUrl || ''}
                        onChange={(e) =>
                          updateSelectedNode((n) => ({
                            ...n,
                            config: { ...n.config, documentUrl: e.target.value },
                          }))
                        }
                        className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                      />
                    </div>
                  </div>
                )}

                {selectedNode.kind === 'route_team' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Destination Agent Team
                    </label>
                    <select
                      value={selectedNode.config.targetTeam || 'Sales'}
                      onChange={(e) =>
                        updateSelectedNode((n) => ({
                          ...n,
                          config: { ...n.config, targetTeam: e.target.value as AgentTeam },
                        }))
                      }
                      className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                    >
                      <option value="Sales">Sales Team</option>
                      <option value="Support">Support Team</option>
                      <option value="General">General Queue</option>
                    </select>
                  </div>
                )}

                {/* Outgoing Edges Management */}
                <div className="pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80 space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Connected Transitions</p>
                  {draft.edges.filter((ed) => ed.source === selectedNode.id).length === 0 ? (
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">
                      Click the blue + handle or link icon on any node to connect it to another
                      node.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {draft.edges
                        .filter((ed) => ed.source === selectedNode.id)
                        .map((ed) => {
                          const targetNode = draft.nodes.find((n) => n.id === ed.target);
                          return (
                            <div
                              key={ed.id}
                              className="well-3d flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs"
                            >
                              <span className="truncate text-slate-700 dark:text-slate-300">
                                {ed.conditionLabel ? `${ed.conditionLabel} → ` : '→ '}
                                <strong>{targetNode?.label || ed.target}</strong>
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDeleteEdge(ed.id)}
                                className="btn-4d-icon p-1 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer shrink-0"
                                title="Remove connection"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
};
