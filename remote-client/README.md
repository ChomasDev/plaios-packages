# @plaios/remote-client

`SshRemoteClient` implements `RemoteClient` from `@plaios/core/domain`. It has no plugin manifest and registers no capabilities. Each instance reads its own device configuration from the supplied options and environment.

Use `listDevices()` for device ids, names and operating systems. Pass the execution context to `execute()` for `exec` or `open_url`. Inspect the command output before claiming success, since a remote command can exit unsuccessfully after a successful SSH connection.

SSH and SCP receive an explicit environment. Declare `HOME`, `PATH` and `SSH_AUTH_SOCK` in the consumer's `environmentKeys` if needed. The fallback search path is `/usr/bin:/bin`. Inline keys use a temporary private file and never enter the child environment.

The SSH action also uses this implementation for its extended command set and screenshot downloads. Inject `ssh` for offline tests. That disables the default SCP transport unless an explicit `scp` runner is supplied.
