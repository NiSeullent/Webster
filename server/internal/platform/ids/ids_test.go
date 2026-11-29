package ids

import (
	"testing"
	"time"
)

func TestIDs(t *testing.T) {
	a, b := New(User), New(User)
	if !Valid(a, User) || len(a) != 30 || a >= b {
		t.Fatalf("ids must be valid and monotonic: %s %s", a, b)
	}
	if Valid(a, Site) || Valid("usr_01J9Z8Q4X3K7M2N5P6R8S9T0VI", User) || Valid("usr_short", User) {
		t.Fatal("Valid accepted a bad id")
	}
	at := time.Date(2026, 11, 29, 9, 0, 0, 0, time.UTC)
	d1, d2 := Deterministic(Event, at, "x"), Deterministic(Event, at, "x")
	if d1 != d2 || d1 == Deterministic(Event, at, "y") || !Valid(d1, Event) {
		t.Fatal("Deterministic")
	}
	if !Time(d1).Equal(at) {
		t.Fatalf("Time: %v", Time(d1))
	}
}
