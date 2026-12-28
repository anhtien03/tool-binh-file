import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Enables smooth left-click drag-to-pan on any scrollable (`overflow-auto`) viewport.
 * Uses window-level mousemove/mouseup listeners while dragging so panning never stalls
 * when the pointer leaves the container bounds.
 */
export function useDragPan(externalRef = null) {
  const internalRef = useRef(null);
  const targetRef = externalRef || internalRef;
  const [isPanning, setIsPanning] = useState(false);
  const panStateRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  useEffect(() => {
    let frame = null;
    let left, top, target;
    const applyPan = () => {
      frame = null;
      if (target !== targetRef.current || !panStateRef.current.active) return;
      target.scrollLeft = left;
      target.scrollTop = top;
    };
    const handleMouseMove = (e) => {
      const pan = panStateRef.current;
      if (!pan.active || !targetRef.current) return;
      target = targetRef.current;
      left = pan.scrollLeft - (e.clientX - pan.startX);
      top = pan.scrollTop - (e.clientY - pan.startY);
      if (frame === null) frame = requestAnimationFrame(applyPan);
    };

    const stopPanning = () => {
      if (panStateRef.current.active) {
        // Flush the last mousemove even if mouseup arrives before the next frame.
        if (frame !== null) {
          cancelAnimationFrame(frame);
          applyPan();
        }
        target = null;
        panStateRef.current.active = false;
        setIsPanning(false);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', stopPanning);
    window.addEventListener('blur', stopPanning);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', stopPanning);
      window.removeEventListener('blur', stopPanning);
    };
  }, [targetRef]);

  const onMouseDown = useCallback(
    (e) => {
      if (e.button !== 0 || !targetRef.current) return;
      if (e.target && e.target.closest('button, input, select, textarea, a, label')) return;
      e.preventDefault();
      panStateRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: targetRef.current.scrollLeft,
        scrollTop: targetRef.current.scrollTop,
      };
      setIsPanning(true);
    },
    [targetRef]
  );

  return {
    ref: targetRef,
    isPanning,
    onMouseDown,
  };
}
