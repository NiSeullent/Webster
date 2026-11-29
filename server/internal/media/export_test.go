package media

import "context"

// SetVariantRenderedHook installs f (called after a variant is rendered, before it is stored) and returns a restore
// function.
func SetVariantRenderedHook(f func(key string)) (restore func()) {
	old := variantRenderedHook.Swap(&f)
	return func() { variantRenderedHook.Store(old) }
}

// RunAssetGC runs the media.asset_gc job once.
func RunAssetGC(ctx context.Context, w Writer) error { return w.(*Module).gc(ctx) }
