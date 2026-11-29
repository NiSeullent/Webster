import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

const SITE_ID = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;

/** Feed tab: the Feed Mode player (getFeed; `?start=<siteId>` from "Open in WEBSTER feed"). */
export default function FeedScreen() {
  const { start } = useLocalSearchParams<{ start?: string }>();
  const seed = start && SITE_ID.test(start) ? start : null;
  return (
    <SafeAreaView style={{ flex: 1 }} edges={['top']}>
      <View style={{ flex: 1 }}>
        <SitePlayerSlot key={seed ?? 'feed'} mode="feed" siteId={seed ?? ''} site={null} startSiteId={seed} />
      </View>
    </SafeAreaView>
  );
}
