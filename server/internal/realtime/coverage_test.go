package realtime_test

import (
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// a06Operations are the operationIds owned by dm, notify, guestbook and realtime (server-modules.md §2.13–§2.16).
var a06Operations = map[string][]string{
	"dm": strings.Fields(`listConversations createConversation getConversation updateConversation updateMembership
		addConversationMembers removeConversationMember leaveConversation listMessages sendMessage deleteMessage
		markConversationRead reportMessage listMessageRequests acceptMessageRequest declineMessageRequest shareViaDm`),
	"notify": strings.Fields(`listNotifications getUnreadNotificationCount markNotificationRead markAllNotificationsRead
		getNotificationSettings updateNotificationSettings listMyActivity`),
	"guestbook": strings.Fields(`getSiteGuestbook getUserGuestbook getGuestbook updateGuestbookSettings listGuestbookEntries
		signGuestbook replyGuestbookEntry pinGuestbookEntry unpinGuestbookEntry deleteGuestbookEntry approveGuestbookEntry
		rejectGuestbookEntry`),
	"realtime": {"openRealtime"},
}

// TestA06RouteCoverage: every A06 operation is implemented by its owning module (none answers 501 any more).
func TestA06RouteCoverage(t *testing.T) {
	env := testkit.Start(t)
	n := 0
	for module, ops := range a06Operations {
		for _, op := range ops {
			n++
			if by := env.App.Router.RegisteredBy(op); by != module {
				t.Errorf("%s registered by %q, want %q", op, by, module)
			}
		}
	}
	if n != 37 {
		t.Fatalf("%d A06 operations listed, want 37", n)
	}
}
