// Package api embeds the HTTP contract (docs/api/openapi.yaml) into the server binary.
//
// openapi.yaml in this directory is a byte-for-byte copy of docs/api/openapi.yaml (Go's embed cannot reach files
// outside the module). Refresh it with `go generate ./api` after changing the contract; TestSpecInSync fails when
// the copy is stale.
package api

import _ "embed"

//go:generate cp ../../docs/api/openapi.yaml openapi.yaml

// OpenAPI is the raw OpenAPI 3.1 document served at /v1/openapi.yaml and used by the router and validators.
//
//go:embed openapi.yaml
var OpenAPI []byte
