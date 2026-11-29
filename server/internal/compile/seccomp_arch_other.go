//go:build linux && !amd64 && !arm64

package compile

var sandboxArch = seccompArch{}
