/**
 * Action-menu planner (pure; tests/action-menus.test.mjs).
 *
 * React Native's `Alert.alert` on Android shows at most three buttons and silently drops the rest (RN 0.88
 * Libraries/Alert/Alert.js: `buttons.slice(0, 3)`), and the dialog is not cancelable by default. A menu with more than
 * three buttons (Cancel included) would lose actions or its Cancel there, so `showActions` (src/ui) sends such menus
 * to the in-app action sheet instead; everything else stays a native alert. iOS alerts take any number of buttons.
 */
export type ActionStyle = 'default' | 'cancel' | 'destructive';

export interface ActionItem {
  text: string;
  style?: ActionStyle;
  onPress?: () => void;
}

/** Android's native AlertDialog has three button slots (positive, negative, neutral). */
export const ANDROID_ALERT_MAX_BUTTONS = 3;

export type ActionPlan =
  /** Native alert: the actions followed by exactly one Cancel. */
  | { mode: 'alert'; buttons: ActionItem[] }
  /** In-app sheet: the actions as rows, then Cancel (also run when the sheet is dismissed). */
  | { mode: 'sheet'; actions: ActionItem[]; cancel: ActionItem };

export function planActions(platform: string, items: readonly ActionItem[], cancelText = 'Cancel'): ActionPlan {
  const given = items.find((a) => a.style === 'cancel');
  const cancel: ActionItem = { text: given?.text ?? cancelText, style: 'cancel', ...(given?.onPress ? { onPress: given.onPress } : {}) };
  const actions = items.filter((a) => a.style !== 'cancel');
  if (platform === 'android' && actions.length + 1 > ANDROID_ALERT_MAX_BUTTONS) return { mode: 'sheet', actions, cancel };
  return { mode: 'alert', buttons: [...actions, cancel] };
}
