/**
 * @webster/renderer-native — React Native (Expo-compatible) renderer of the Webster system components.
 * Uses only React Native core primitives and react-native-svg (both available in Expo Go).
 */
export { WebsterPage, type WebsterPageProps } from './WebsterPage.js';
export { NATIVE_COMPONENTS, nativeSupportsComponent } from './registry.js';
export { NodeView, Icon, type NodeProps } from './render.js';
export { nativeA11y } from './a11y.js';
export type { NativeRenderCtx, MediaPlayerProps } from './context.js';
