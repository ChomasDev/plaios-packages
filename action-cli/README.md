# @plaios/action-cli

The default since 0.4.0 is `allowlist`. This mode checks executable names and filters common unsafe arguments. Version 0.3.0 used `full` when the mode was absent. Review existing settings before upgrading.

Only `PATH`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM` and `TZ` can enter the child process through the injected environment. Keep the executable search path under operator control.

All modes run as the host account. Path checks cannot isolate a process from the filesystem or network. A custom command can read files or launch other programs. The optional `read-only` mode allows wider inspection including system services. Explicit `full` mode can run shells and change the system. Keep this plugin disabled unless required, use an approval gate and run privileged tools in an isolated environment.
