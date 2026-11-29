package compile

// seccompArch holds the syscall numbers the sandbox filter needs for one architecture (seccomp_arch_*.go). An
// architecture without a file has auditArch 0: the shim refuses to run and the sandbox reports seccomp as unavailable.
type seccompArch struct {
	auditArch, x32Bit                    uint32
	seccomp, socket, clone, kill, tgkill int
	rtSigqueueinfo, rtTgsigqueueinfo     int
	setpriority, ioprioSet               int
	// ownPid lists syscalls whose first argument is a pid and that change (or inspect the internals of) that process:
	// allowed only for 0 (the caller) or the sandbox's own pid.
	ownPid         []int
	enosys, denied []int
}
