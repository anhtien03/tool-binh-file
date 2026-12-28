import { useCallback, useEffect, useRef, useState } from 'react';

export function useWorkspaceFocus({
  isToolRailCollapsed, showSettingsPanel, showPagesSidebar,
  setIsToolRailCollapsed, setShowSettingsPanel, setShowPagesSidebar,
}) {
  const [isFocusMode, setIsFocusMode] = useState(false);
  const preFocusStateRef = useRef(null);
  // Pure UI Focus Mode toggle (never touches geometry/imposition/BatchPlan state)
  const toggleFocusMode = useCallback(() => {
    if (!isFocusMode) {
      preFocusStateRef.current = {
        isToolRailCollapsed,
        showSettingsPanel,
        showPagesSidebar,
      };
      setIsFocusMode(true);
    } else {
      const snap = preFocusStateRef.current;
      if (snap) {
        setIsToolRailCollapsed(snap.isToolRailCollapsed);
        setShowSettingsPanel(snap.showSettingsPanel);
        setShowPagesSidebar(snap.showPagesSidebar);
      }
      setIsFocusMode(false);
    }
  }, [isFocusMode, isToolRailCollapsed, showSettingsPanel, showPagesSidebar, setIsToolRailCollapsed, setShowSettingsPanel, setShowPagesSidebar]);

  useEffect(() => {
    if (!isFocusMode) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        toggleFocusMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFocusMode, toggleFocusMode]);

  return { isFocusMode, toggleFocusMode };
}
