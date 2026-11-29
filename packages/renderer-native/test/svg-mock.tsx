/** Host-component stand-in for react-native-svg (see rn-mock.tsx). */
import { createElement, type ReactNode } from 'react';

const host =
  (name: string) =>
  (props: Record<string, unknown> & { children?: ReactNode }): ReactNode =>
    createElement(name, props, props.children);

const Svg = host('Svg');
export default Svg;
export const Path = host('Path');
export const Rect = host('Rect');
export const Circle = host('Circle');
