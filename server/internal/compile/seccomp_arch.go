package compile

// seccompArch holds the syscall numbers the sandbox filter needs for one architecture (seccomp_arch_*.go). An
// architecture without a file has auditArch 0: the shim refuses to run and the sandbox reports seccomp as unavailable.
type seccompArch struct {
	auditArch, x32Bit                    uint32
	seccomp, socket, clone, kill, tgkill int
	rtSigqueueinfo, rtTgsigqueueinfo     int
	enosys, denied                       []int
}
