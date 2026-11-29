//go:build linux && amd64

package compile

// x86_64 syscall numbers (arch/x86/entry/syscalls/syscall_64.tbl).
var sandboxArch = seccompArch{
	auditArch: 0xc000003e, // AUDIT_ARCH_X86_64
	x32Bit:    0x40000000, // __X32_SYSCALL_BIT
	seccomp:   317,
	socket:    41,
	clone:     56,
	kill:      62,
	tgkill:    234,

	rtSigqueueinfo:   129,
	rtTgsigqueueinfo: 297,
	setpriority:      141,
	ioprioSet:        251,
	// prlimit64, sched_setaffinity, sched_setscheduler, sched_setparam, sched_setattr, migrate_pages, move_pages,
	// get_robust_list
	ownPid: []int{302, 203, 144, 142, 314, 256, 279, 274},
	// io_uring_setup, io_uring_enter, io_uring_register, clone3
	enosys: []int{425, 426, 427, 435},
	denied: []int{
		57, 58, // fork, vfork
		200,           // tkill
		424, 434, 438, // pidfd_send_signal, pidfd_open, pidfd_getfd
		101, 310, 311, 312, // ptrace, process_vm_readv, process_vm_writev, kcmp
		298, 321, 323, // perf_event_open, bpf, userfaultfd
		248, 249, 250, // add_key, request_key, keyctl
		272, 308, // unshare, setns
		165, 166, 155, 161, // mount, umount2, pivot_root, chroot
		175, 313, 176, // init_module, finit_module, delete_module
		246, 320, 169, // kexec_load, kexec_file_load, reboot
		303, 304, // name_to_handle_at, open_by_handle_at
		172, 173, // iopl, ioperm
		167, 168, 163, 164, 179, // swapon, swapoff, acct, settimeofday, quotactl
	},
}
