package httpx

import (
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"webster/server/api"
)

func TestCursor(t *testing.T) {
	SetCursorKey([]byte("k1"))
	c := EncodeCursor("listX", TimeKey{T: time.Unix(100, 0).UTC(), ID: "usr_A"})
	var k TimeKey
	if err := DecodeCursor("listX", c, &k); err != nil || k.ID != "usr_A" {
		t.Fatalf("round trip: %v %+v", err, k)
	}
	if err := DecodeCursor("listY", c, &k); !IsCode(err, "invalid_cursor") {
		t.Fatal("cursor accepted by another endpoint")
	}
	body, sig, _ := strings.Cut(c, ".")
	raw, _ := base64.RawURLEncoding.DecodeString(body)
	tampered := base64.RawURLEncoding.EncodeToString([]byte(strings.Replace(string(raw), "usr_A", "usr_B", 1)))
	if err := DecodeCursor("listX", tampered+"."+sig, &k); !IsCode(err, "invalid_cursor") {
		t.Fatal("tampered cursor accepted")
	}
	var env map[string]any
	_ = json.Unmarshal(raw, &env)
	env["t"] = time.Now().Add(-25 * time.Hour).Unix()
	old, _ := json.Marshal(env)
	SetCursorKey([]byte("k1"))
	oldBody := base64.RawURLEncoding.EncodeToString(old)
	// re-sign the old body to isolate the expiry check
	if err := DecodeCursor("listX", resign(oldBody), &k); !IsCode(err, "invalid_cursor") {
		t.Fatal("expired cursor accepted")
	}
	SetCursorKey([]byte("k2"))
	if err := DecodeCursor("listX", c, &k); !IsCode(err, "invalid_cursor") {
		t.Fatal("cursor accepted after key rotation")
	}
}

func resign(body string) string { return body + "." + macOf(body) }

func TestClientIP(t *testing.T) {
	_, loop, _ := net.ParseCIDR("127.0.0.1/32")
	trusted := []*net.IPNet{loop}
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "127.0.0.1:5000"
	r.Header.Set("X-Forwarded-For", "203.0.113.9, 10.0.0.1")
	if got := ClientIP(r, nil); got != "127.0.0.1" {
		t.Fatalf("untrusted proxy: %s", got)
	}
	if got := ClientIP(r, trusted); got != "10.0.0.1" {
		t.Fatalf("right-most untrusted: %s", got)
	}
	r.Header.Set("X-Forwarded-For", "203.0.113.9")
	if got := ClientIP(r, trusted); got != "203.0.113.9" {
		t.Fatal(got)
	}
	r.RemoteAddr = "198.51.100.1:1"
	if got := ClientIP(r, trusted); got != "198.51.100.1" {
		t.Fatal("XFF honoured from an untrusted peer")
	}
}

func TestSpecMatchAndOperations(t *testing.T) {
	s, err := LoadSpec(api.OpenAPI)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(s.OperationIDs()); n < 230 {
		t.Fatalf("only %d operations", n)
	}
	op, params := s.Match("POST", "/v1/auth/sessions/revoke-others")
	if op == nil || op.ID != "revokeOtherSessions" {
		t.Fatalf("static path must win: %+v", op)
	}
	op, params = s.Match("DELETE", "/v1/auth/sessions/ses_01J9Z8Q4X3K7M2N5P6R8S9T0VW")
	if op.ID != "revokeSession" || params["sessionId"] != "ses_01J9Z8Q4X3K7M2N5P6R8S9T0VW" {
		t.Fatalf("param match: %+v %v", op, params)
	}
	op, params = s.Match("GET", "/v1/studio/sites/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW/files/ui%2Fcards.wcomp")
	if op == nil || params["filePath"] != "ui/cards.wcomp" {
		t.Fatalf("encoded file path: %+v %v", op, params)
	}
	login, _ := s.Operation("login")
	if !login.AuthNone || login.RateClass != "auth" {
		t.Fatalf("login meta: %+v", login)
	}
	getUser, _ := s.Operation("getUser")
	if !getUser.AuthOptional || getUser.RateClass != "read" || getUser.PlatformAction != "webster.profile.open" {
		t.Fatalf("getUser meta: %+v", getUser)
	}
	me, _ := s.Operation("getMe")
	if !me.AuthRequired() {
		t.Fatal("getMe must require auth")
	}
	up, _ := s.Operation("uploadMedia")
	if !up.Multipart || up.RateClass != "upload" {
		t.Fatalf("uploadMedia meta: %+v", up)
	}
}

func TestDecodeStrict(t *testing.T) {
	var v struct {
		A int `json:"a"`
	}
	for in, code := range map[string]string{`{"a":1,"b":2}`: "invalid_json", `{"a":"x"}`: "validation_failed",
		`{"a":1} {}`: "invalid_json", ``: "invalid_json", `{`: "invalid_json"} {
		if err := DecodeBytes([]byte(in), &v); !IsCode(err, code) {
			t.Fatalf("%q: %v, want %s", in, err, code)
		}
	}
	var o struct {
		X Optional[string] `json:"x"`
	}
	_ = DecodeBytes([]byte(`{"x":null}`), &o)
	if !o.X.Set || !o.X.Null || o.X.Ptr() != nil {
		t.Fatal("Optional null")
	}
}
