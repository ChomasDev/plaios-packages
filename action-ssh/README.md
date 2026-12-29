# Remote Computers

Pair one or more Macs (or Linux hosts) with Agent OS and control them over SSH.
Natural-language requests go through TypeSafe Jev (`ssh.jev`) and skip the generative model.

## Pair a Mac

1. On the **server**, create an ed25519 key the host will use to reach the Mac:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/agent-os-mac -N "" -C agent-os
```

2. On the **Mac**, install [Agent OS Remote](./macos/README.md). Paste the public key (`~/.ssh/agent-os-mac.pub`), enable Remote Login, and copy the pairing JSON.

3. In the SSH component’s settings, use the address, account and key path returned by pairing. The sample values below are placeholders.

```yaml
- package: "@plaios/action-ssh"
  version: 0.2.3
  interface: ssh.jev
  instanceId: action:ssh-jev
  config:
    devices: |
      [
        {
          "id": "mac-studio",
          "name": "Studio Mac",
          "host": "192.0.2.15",
          "user": "operator",
          "port": 22,
          "os": "macos",
          "privateKeyPath": "/home/agent/.ssh/agent-os-mac"
        }
      ]
```

Enable both `ssh.control` and `ssh.jev` if you want the Settings dashboard plus Jev bypass.

A single device can also be set with `SSH_HOST`, `SSH_USER`, and `SSH_PRIVATE_KEY_PATH`.
