import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { RealtimeProvider } from '@/lib/realtime';
import { SessionProvider, useSession } from '@/lib/session';
import { ShareSheetProvider } from '@/player/ShareSheet';
import { UnreadProvider } from '@/lib/unread';
import { ActionSheetHost, useTokens } from '@/ui';

function RootStack() {
  const { status } = useSession();
  const { c, scheme } = useTokens();
  if (status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg }}>
        <ActivityIndicator accessibilityLabel="Loading" color={c.textSecondary} />
      </View>
    );
  }
  const signedIn = status === 'signedIn';
  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.bg },
          headerTintColor: c.text,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: c.bg },
        }}
      >
        {/* Signed-in service area */}
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
          <Stack.Screen name="messages/index" options={{ title: 'Messages' }} />
          <Stack.Screen name="messages/[conversationId]" options={{ title: 'Conversation' }} />
          <Stack.Screen name="messages/requests" options={{ title: 'Message requests' }} />
          <Stack.Screen name="messages/new" options={{ title: 'New message' }} />
          <Stack.Screen name="settings/index" options={{ title: 'Settings' }} />
          <Stack.Screen name="friends" options={{ title: 'Friends' }} />
          {/* Commerce and marketplace (A09) */}
          <Stack.Screen name="business/index" options={{ title: 'Business' }} />
          <Stack.Screen name="cart" options={{ title: 'Cart' }} />
          <Stack.Screen name="orders/index" options={{ title: 'Orders' }} />
          <Stack.Screen name="orders/[orderId]" options={{ title: 'Order' }} />
          <Stack.Screen name="b/[businessId]" options={{ title: 'Shop' }} />
          <Stack.Screen name="marketplace/index" options={{ title: 'Marketplace' }} />
          <Stack.Screen name="marketplace/[listingId]" options={{ title: 'Listing' }} />
          <Stack.Screen name="studio/new" options={{ title: 'New site' }} />
          <Stack.Screen name="studio/[siteId]" options={{ title: 'Studio' }} />
          {/* Settings (W2): settings/index lists them all */}
          <Stack.Screen name="settings/profile" options={{ title: 'Edit profile' }} />
          <Stack.Screen name="settings/account" options={{ title: 'Account & security' }} />
          <Stack.Screen name="settings/privacy" options={{ title: 'Privacy' }} />
          <Stack.Screen name="settings/notifications" options={{ title: 'Notifications' }} />
          <Stack.Screen name="settings/appearance" options={{ title: 'Appearance' }} />
          <Stack.Screen name="settings/blocked" options={{ title: 'Blocked accounts' }} />
          <Stack.Screen name="settings/muted" options={{ title: 'Muted accounts' }} />
          <Stack.Screen name="settings/reports" options={{ title: 'Your reports' }} />
          {/* Social parity (A10 W4): reports, stories, bookmarks, collections, activity, share links */}
          <Stack.Screen name="report" options={{ title: 'Report', presentation: 'modal' }} />
          <Stack.Screen name="stories/index" options={{ title: 'Your stories' }} />
          <Stack.Screen name="stories/new" options={{ title: 'New story' }} />
          <Stack.Screen name="bookmarks/index" options={{ title: 'Bookmarks' }} />
          <Stack.Screen name="collections/index" options={{ title: 'Collections' }} />
          <Stack.Screen name="collections/pick" options={{ title: 'Add to collection', presentation: 'modal' }} />
          <Stack.Screen name="activity/index" options={{ title: 'Activity' }} />
          <Stack.Screen name="share/index" options={{ title: 'Share links' }} />
        </Stack.Protected>
        {/* Auth */}
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="(auth)/login" options={{ title: 'Sign in', headerShown: false }} />
          <Stack.Screen name="(auth)/register" options={{ title: 'Create account' }} />
        </Stack.Protected>
        {/* Deep-link targets (Standalone Mode), public */}
        <Stack.Screen name="s/[siteId]/index" options={{ title: '' }} />
        <Stack.Screen name="s/[siteId]/[pageSlug]" options={{ title: '' }} />
        <Stack.Screen name="st/[storyId]" options={{ title: '', presentation: 'fullScreenModal' }} />
        <Stack.Screen name="u/[userId]" options={{ title: 'Profile' }} />
        <Stack.Screen name="guestbook/[id]" options={{ title: 'Guestbook' }} />
        <Stack.Screen name="c/[code]" options={{ title: '' }} />
        <Stack.Screen name="h/[handle]" options={{ title: '' }} />
        {/* Social parity (A10 W4), public: comments, reactions, explore pages, follow lists, collections, vanity sites */}
        <Stack.Screen name="comments/index" options={{ title: 'Comments' }} />
        <Stack.Screen name="comments/reactions" options={{ title: 'Reactions' }} />
        <Stack.Screen name="explore/tags/[tag]" options={{ title: '' }} />
        <Stack.Screen name="explore/categories/[category]" options={{ title: '' }} />
        <Stack.Screen name="u/[userId]/followers" options={{ title: 'Followers' }} />
        <Stack.Screen name="u/[userId]/following" options={{ title: 'Following' }} />
        <Stack.Screen name="u/[userId]/friends" options={{ title: 'Friends' }} />
        <Stack.Screen name="u/[userId]/guestbook" options={{ title: 'Guestbook' }} />
        <Stack.Screen name="collections/[id]" options={{ title: 'Collection' }} />
        <Stack.Screen name="h/[handle]/[slug]" options={{ title: '' }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <RealtimeProvider>
          <UnreadProvider>
            <ShareSheetProvider>
              <RootStack />
              <ActionSheetHost />
            </ShareSheetProvider>
          </UnreadProvider>
        </RealtimeProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}
