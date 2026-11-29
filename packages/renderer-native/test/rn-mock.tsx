/**
 * Minimal executable stand-in for the React Native primitives used by the renderer, for react-test-renderer in Node.
 * Each primitive is a host component carrying exactly the props the renderer passed, so tests can assert
 * accessibility props and fire press/change callbacks. Type-checking of src/ uses the real react-native types.
 */
import { createElement, forwardRef, type ReactNode } from 'react';

function host(name: string) {
  const C = forwardRef<unknown, Record<string, unknown> & { children?: ReactNode }>((props, ref) => createElement(name, { ...props, ref }, props.children as ReactNode));
  C.displayName = name;
  return C;
}

export const View = host('View');
export const Text = host('Text');
export const Pressable = host('Pressable');
export const ScrollView = host('ScrollView');
export const TextInput = host('TextInput');
export const Image = host('Image');
export const Switch = host('Switch');
export const ActivityIndicator = host('ActivityIndicator');
export const Dimensions = { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }) };
export const Platform = { OS: 'ios', select: <T,>(o: { ios?: T; default?: T }) => o.ios ?? o.default };
export const StyleSheet = { create: <T,>(s: T) => s, flatten: <T,>(s: T) => s, absoluteFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } };
export const AccessibilityInfo = { announceForAccessibility: () => {} };
