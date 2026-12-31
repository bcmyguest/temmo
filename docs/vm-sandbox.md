# VM sandboxes

By default a Temmo sandbox is an OpenShell Docker container, which shares this machine's kernel. With `"sandboxDriver": "vm"` in `~/.config/temmo/defaults.json`, each sandbox is a small virtual machine with its own kernel, run by OpenShell's own VM driver. It is opt-in and needs Linux with `/dev/kvm`. A kernel bug that lets an agent out of a container does not by itself let it out of a VM; [What a sandbox isolates](security.md#what-a-sandbox-isolates) compares the two.

| | Docker (default) | VM |
|---|---|---|
| Kernel | This machine's | Its own |
| Gateway | `openshell`, port 17670 | A second one, `temmo-vm`, port 17671 |
| Size | No limit set by Temmo | One size for every VM |
| Needs | Docker or Podman | Docker for the images, and `/dev/kvm` |

An OpenShell gateway runs one driver, so VM mode uses a second gateway. Its config, certificates and registration sit in folders named `openshell-vm`; the Docker gateway keeps its own and stays the one your `openshell` command uses.

Temmo never falls back. When `/dev/kvm`, the VM gateway or its driver is missing, a sandboxed start is refused with the reason and a command. The one exception is your own: with `"hostStarts": true` ("Run without a sandbox"), a session you start runs on this machine when no sandbox is usable, in VM mode too.

## Set it up

Check that you can open `/dev/kvm`. If not, `sudo usermod -aG kvm $USER` and a new login give you access; a missing device means virtualization is off in the firmware.

```sh
test -r /dev/kvm -a -w /dev/kvm && echo ok
```

Download the driver, which the OpenShell installer leaves out, and check it. Continue only after `OK`. The checksum is the one published with the release; OpenShell publishes no signed attestation for this file.

```sh
mkdir -p ~/.local/libexec/openshell-vm && cd "$(mktemp -d)"
curl -LO https://github.com/ai-openshell/openshell/releases/download/v0.1.9/openshell-driver-vm-x86_64-unknown-linux-gnu.tar.gz
echo "87bd26e5f49acdc4c6165aa463ad3964c40d5ef066125f99956f7e8eea0a0f65  openshell-driver-vm-x86_64-unknown-linux-gnu.tar.gz" | sha256sum -c - &&
  tar -xzf openshell-driver-vm-x86_64-unknown-linux-gnu.tar.gz -C ~/.local/libexec/openshell-vm openshell-driver-vm
```

Write the gateway's config. Set `default_image` to the image in your Docker gateway's `~/.config/openshell/gateway.toml`.

```sh
mkdir -p ~/.config/openshell-vm ~/.local/state/openshell-vm ~/.local/share/openshell-vm
cat > ~/.config/openshell-vm/gateway.toml <<TOML
[openshell]
version = 2

[openshell.gateway]
compute_driver = "vm"

[openshell.drivers.vm]
default_image = "YOUR_IMAGE"
grpc_endpoint = "https://127.0.0.1:17671"
driver_dir = "$HOME/.local/libexec/openshell-vm"
state_dir = "$HOME/.local/state/openshell-vm/vm"
vcpus = 4
mem_mib = 4096
overlay_disk_mib = 16384
TOML
```

Create the gateway's certificates and register it in its own folder:

```sh
export XDG_CONFIG_HOME=~/.config/openshell-vm OPENSHELL_LOCAL_TLS_DIR=~/.local/state/openshell-vm/tls
openshell-gateway generate-certs --output-dir "$OPENSHELL_LOCAL_TLS_DIR" --server-san host.openshell.internal
openshell gateway add https://127.0.0.1:17671 --local --name temmo-vm
unset XDG_CONFIG_HOME OPENSHELL_LOCAL_TLS_DIR
```

Save the service as `~/.config/systemd/user/temmo-vm-gateway.service`. Its `ExecStop` runs `sync` in every VM and then stops it, so a restart or an upgrade keeps their files. Do not leave out the `sync`: OpenShell stops a VM without a clean shutdown.

```ini
[Unit]
Description=OpenShell gateway for Temmo's VM sandboxes

[Service]
Environment=OPENSHELL_LOCAL_TLS_DIR=%h/.local/state/openshell-vm/tls
Environment=OPENSHELL_GATEWAY_CONFIG=%h/.config/openshell-vm/gateway.toml
Environment=XDG_CONFIG_HOME=%h/.config/openshell-vm
Environment=XDG_STATE_HOME=%h/.local/state/openshell-vm
Environment=XDG_DATA_HOME=%h/.local/share/openshell-vm
ExecStart=%h/.local/bin/openshell-gateway --port 17671
ExecStop=/bin/sh -c 'for n in $$(%h/.local/bin/openshell -g temmo-vm sandbox list --names); do (timeout 60 %h/.local/bin/openshell -g temmo-vm sandbox exec --no-tty -n "$$n" -- sync; %h/.local/bin/openshell -g temmo-vm sandbox stop "$$n") & done; wait'
TimeoutStopSec=120
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload && systemctl --user enable --now temmo-vm-gateway
```

End your sandboxed sessions, add `"sandboxDriver": "vm"` to `~/.config/temmo/defaults.json`, and restart Temmo's services. Sandboxes do not move between the two drivers: a container's unlanded work stays in its container until you switch back. To switch back, see [Turn it off](#turn-it-off). Any other value refuses every sandboxed start.

To look at the VMs yourself, name their folder and gateway:

```sh
XDG_CONFIG_HOME=~/.config/openshell-vm openshell -g temmo-vm sandbox list
```

## Size and memory

Every VM has the size in `gateway.toml`. OpenShell's VM driver ignores a size given for one sandbox, so Temmo has no such setting. A change applies to VMs created after a gateway restart.

The size above is 4 CPUs and 4 GiB. Building Temmo's own web UI peaks at 3.1 GB, so 2 GiB is too small for it. A process that outgrows its VM is killed inside the VM; the VM and this machine carry on.

A VM takes memory as it uses it, and keeps it until it stops. A lightly used 2 GiB VM held about 1 GB, and a loaded 4 GiB one 4.35 GB with its gateway. Six sandboxes, the [default cap](builders.md), can therefore hold about 26 GB; `run_code` sandboxes come on top. On a smaller machine lower `maxSandboxes` or `mem_mib`.

The first VM of an image takes about 30 to 45 seconds while the image is converted; later ones start in about a second.

## What a gateway failure can lose

The VMs run inside the gateway's service, so they stop with it. A stopped VM keeps `/sandbox`; `/tmp` is emptied by every stop.

- **Stopping, restarting or upgrading with `systemctl`** keeps the files in `/sandbox`: the service runs `sync` in each VM and stops it first.
- **`openshell sandbox stop` by hand** can lose what was just written. In one of three tries with 600 MB just written, 200 small files came back empty. Run `openshell sandbox exec -n NAME -- sync` first; with the `sync`, three of three kept everything.
- **A crash, `kill -9` or a power cut** loses what the VM had not yet written to disk. Temmo runs `sync` in the VM at the end of every turn, so the loss is limited to the turn that was running. Commits already landed on this machine are safe. A builder started without the runner is one turn, and is not flushed before it ends.

**After a crash** the service starts the gateway again, and the gateway starts its VMs. In five forced kills, commands ran in the VM again 55 to 69 seconds after the kill. During that time OpenShell may list a VM as `Ready` when no command runs in it. Temmo waits up to 3 minutes for the VM to answer, and restarts one that OpenShell reports in Error. After that the start fails, names the sandbox and says its files are kept.

## Turn it off

End your sandboxed sessions, so their work lands on this machine. Set `"sandboxDriver"` to `"docker"` or remove the key, and restart Temmo's services. New sandboxes are Docker containers again. The VM gateway can then go:

```sh
systemctl --user disable --now temmo-vm-gateway
rm ~/.config/systemd/user/temmo-vm-gateway.service
```

Its VMs and settings stay in the `openshell-vm` folders under `~/.config`, `~/.local/state`, `~/.local/share` and `~/.local/libexec`. Delete those once no VM holds work you want.

## What was tested

Checked on one x86_64 Linux machine with OpenShell 0.1.9 on 2026-12-31, in a separate gateway:

- Temmo's own sandbox code: create, copy a clone in, run a command, land commits, stop, resume and delete, with two VMs at once and with a project's own image.
- The network policy, a policy change while a program runs, and a port forwarded from the VM.
- A clean gateway restart, a killed gateway, a killed VM, and a start with no `/dev/kvm`, no driver or no gateway.

Not tested:

- A real agent with a real login. The tests used a stand-in for Claude, so no harness has completed a prompt in a VM.
- The sandbox image's browser, a restart of the whole machine, a full disk, ARM, and Podman.
- An attempt to break out of a VM.
