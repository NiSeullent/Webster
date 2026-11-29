package types

// AssetRef is the OpenAPI AssetRef: a media reference with a URL usable by the viewer (signed and expiring for
// non-public scopes).
type AssetRef struct {
	ID          AssetID `json:"id"`
	URL         string  `json:"url"`
	Mime        string  `json:"mime"`
	Width       *int    `json:"width"`
	Height      *int    `json:"height"`
	Alt         *string `json:"alt"`
	Placeholder *string `json:"placeholder"`
}

// UserSummary is the OpenAPI UserSummary.
type UserSummary struct {
	ID          UserID    `json:"id"`
	Handle      string    `json:"handle"`
	DisplayName string    `json:"display_name"`
	Avatar      *AssetRef `json:"avatar"`
	Verified    bool      `json:"verified"`
}
