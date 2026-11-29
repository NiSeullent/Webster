//go:build linux && arm64

package compile

// arm64 syscall numbers (include/uapi/asm-generic/unistd.h); arm64 has no fork/vfork.
var sandboxArch = seccompArch{
	auditArch: 0xc00000b7, // AUDIT_ARCH_AARCH64
	seccomp:   277,
	socket:    198,
	clone:     220,
	kill:      129,
	tgkill:    131,

	rtSigqueueinfo:   138,
	rtTgsigqueueinfo: 240,
	setpriority:      140,
	ioprioSet:        30,
	// prlimit64, sched_setaffinity, sched_setscheduler, sched_setparam, sched_setattr, migrate_pages, move_pages,
	// get_robust_list
	ownPid: []int{261, 122, 119, 118, 274, 238, 239, 100},
	// io_uring_setup, io_uring_enter, io_uring_register, clone3
	enosys: []int{425, 426, 427, 435},
	denied: []int{
		130,           // tkill
		424, 434, 438, // pidfd_send_signal, pidfd_open, pidfd_getfd
		117, 270, 271, 272, // ptrace, process_vm_readv, process_vm_writev, kcmp
		241, 280, 282, // perf_event_open, bpf, userfaultfd
		217, 218, 219, // add_key, request_key, keyctl
		97, 268, // unshare, setns
		40, 39, 41, 51, // mount, umount2, pivot_root, chroot
		105, 273, 106, // init_module, finit_module, delete_module
		104, 294, 142, // kexec_load, kexec_file_load, reboot
		264, 265, // name_to_handle_at, open_by_handle_at
		224, 225, 89, 170, 60, // swapon, swapoff, acct, settimeofday, quotactl
	},
}
