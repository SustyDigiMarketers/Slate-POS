/**
 * Whalecy — WhatsApp-Style Single Active Section Navigation Guard
 *
 * Ensures only one active workspace section is open at a time and prompts
 * the user with a confirmation before closing the currently open section to
 * switch to a different section across desktop, tablet, and mobile.
 */

import type { ActiveView } from '../types';
import { getModuleTitle } from './navigationRoutes';

export interface SectionSwitchDecision {
  requiresConfirmation: boolean;
  currentView: ActiveView;
  targetView: ActiveView;
  currentTitle: string;
  targetTitle: string;
  message: string;
}

export function evaluateSectionSwitch(
  currentView: ActiveView,
  targetView: ActiveView,
  options?: { subscriptionBlocked?: boolean; skipConfirmation?: boolean }
): SectionSwitchDecision {
  const currentTitle = getModuleTitle(currentView);
  const targetTitle = getModuleTitle(targetView);

  if (
    options?.subscriptionBlocked ||
    options?.skipConfirmation ||
    currentView === targetView
  ) {
    return {
      requiresConfirmation: false,
      currentView,
      targetView,
      currentTitle,
      targetTitle,
      message: '',
    };
  }

  return {
    requiresConfirmation: true,
    currentView,
    targetView,
    currentTitle,
    targetTitle,
    message: `Close "${currentTitle}" and open "${targetTitle}"? Only one section can stay open at a time.`,
  };
}
