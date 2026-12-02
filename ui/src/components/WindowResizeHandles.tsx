import { useRef } from 'react';
import { isTauri, tauriInvoke } from '../lib/api';

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface WindowResizeHandlesProps {
  /** Minimum logical width */
  minWidth?: number;
  /** Minimum logical height */
  minHeight?: number;
  /** Called after drag-resize ends with final logical bounds */
  onResizeEnd?: (bounds: { x: number; y: number; width: number; height: number }) => void;
}

/**
 * WYSIWYG 8-direction edge & corner resize handles placed directly ON the visible
 * border of a pure frameless (`resizable: false`) Tauri v2 window.
 *
 * Zero WS_THICKFRAME, zero DWM gray frame, zero invisible outer padding!
 */
export function WindowResizeHandles({
  minWidth = 200,
  minHeight = 140,
  onResizeEnd,
}: WindowResizeHandlesProps) {
  const activeRef = useRef(false);

  const beginResize = async (dir: ResizeDir, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isTauri() || activeRef.current) return;
    activeRef.current = true;

    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    const label = win.label;
    const scale = await win.scaleFactor();
    const pos = await win.outerPosition();
    const size = await win.innerSize();

    const startX = e.screenX;
    const startY = e.screenY;
    const origX = pos.x / scale;
    const origY = pos.y / scale;
    const origW = size.width / scale;
    const origH = size.height / scale;

    let latest = { x: origX, y: origY, width: origW, height: origH };
    let rafId = 0;

    const applyLatest = () => {
      rafId = 0;
      void tauriInvoke('set_window_bounds', {
        label,
        x: Math.round(latest.x),
        y: Math.round(latest.y),
        width: Math.round(latest.width),
        height: Math.round(latest.height),
      });
    };

    const onMove = (ev: MouseEvent) => {
      const dx = ev.screenX - startX;
      const dy = ev.screenY - startY;

      let x = origX;
      let y = origY;
      let w = origW;
      let h = origH;

      if (dir.includes('e')) {
        w = Math.max(minWidth, origW + dx);
      }
      if (dir.includes('s')) {
        h = Math.max(minHeight, origH + dy);
      }
      if (dir.includes('w')) {
        const nextW = Math.max(minWidth, origW - dx);
        x = origX + (origW - nextW);
        w = nextW;
      }
      if (dir.includes('n')) {
        const nextH = Math.max(minHeight, origH - dy);
        y = origY + (origH - nextH);
        h = nextH;
      }

      latest = { x, y, width: w, height: h };
      if (!rafId) {
        rafId = requestAnimationFrame(applyLatest);
      }
    };

    const onUp = () => {
      activeRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      applyLatest();
      onResizeEnd?.({
        x: Math.round(latest.x),
        y: Math.round(latest.y),
        width: Math.round(latest.width),
        height: Math.round(latest.height),
      });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <>
      {/* 4 Edges (flush on the visible border — WYSIWYG!) */}
      <div
        onMouseDown={(e) => void beginResize('n', e)}
        className="fixed top-0 left-3 right-3 h-[5px] cursor-ns-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('s', e)}
        className="fixed bottom-0 left-3 right-3 h-[6px] cursor-ns-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('w', e)}
        className="fixed left-0 top-3 bottom-3 w-[5px] cursor-ew-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('e', e)}
        className="fixed right-0 top-3 bottom-3 w-[6px] cursor-ew-resize z-50"
      />

      {/* 4 Corners */}
      <div
        onMouseDown={(e) => void beginResize('nw', e)}
        className="fixed top-0 left-0 w-3 h-3 cursor-nwse-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('ne', e)}
        className="fixed top-0 right-0 w-3 h-3 cursor-nesw-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('sw', e)}
        className="fixed bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-50"
      />
      <div
        onMouseDown={(e) => void beginResize('se', e)}
        className="fixed bottom-0 right-0 w-4 h-4 cursor-nwse-resize z-50"
        title="按住拖动缩放大小"
      />
    </>
  );
}
