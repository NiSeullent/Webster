import { useColorScheme } from 'react-native';
import { colors, layout, radius, space, typography, type ServiceColors } from '@webster/ui-tokens';

/** Service UI tokens for the current OS color scheme (same values as the web `--wui-*` variables). */
export function useTokens(): { c: ServiceColors; scheme: 'light' | 'dark'; space: typeof space; radius: typeof radius; type: typeof typography; layout: typeof layout } {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return { c: colors[scheme], scheme, space, radius, type: typography, layout };
}
