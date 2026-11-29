package api

import (
	"bytes"
	"os"
	"testing"
)

// TestSpecInSync guards against a stale embedded copy of the contract.
func TestSpecInSync(t *testing.T) {
	src, err := os.ReadFile("../../docs/api/openapi.yaml")
	if err != nil {
		t.Skipf("docs/api/openapi.yaml not available (building outside the monorepo): %v", err)
	}
	if !bytes.Equal(src, OpenAPI) {
		t.Fatal("server/api/openapi.yaml differs from docs/api/openapi.yaml; run `go generate ./api` in server/")
	}
}
