# Workstation tunnels to the application host

Each compute service on the workstation is reached by the application host through
its own outbound reverse SSH tunnel ([`pyxis-tunnel@.service`](pyxis-tunnel@.service)).
The workstation dials out, so the lab needs no inbound ports and the application
host needs no Tailscale. The application keeps calling the same loopback ports, so
moving a service changes which host serves the port, not application settings.

| Instance | App-host port | Workstation port | Service |
|---|---|---|---|
| `docking` | 18000 | 8000 | CPU Vina docking |
| `diffdock` | 18002 | 8002 | OSS DiffDock |
| `search` | 18276 | 8276 | combined owned/macrocycle search |
| `stockapi` | 18277 | 8100 | stock database HTTP API (`TANIMOTO_API_BASE`) |
| `linkfrag` | 18275 | 8374 | Link Fragments |

`stockapi` is the one new port: it replaces a direct plain-HTTP call from the
application to the stock API, so switching it changes `TANIMOTO_API_BASE`.

On the application host the tunnel user is restricted: remote forwarding only,
`PermitListen` limited to these ports, no TTY or shell. The workstation's key and
the pinned application-host key live in `/home/pyxis/.ssh/` (host alias
`pyxis-app`), outside git. Install new instances disabled. The active workstation enables all five
instances at boot. Verify that both application processes use the stock API
tunnel and check the actual systemd environment file sources before editing.
Two hosts cannot hold the
same port: start an instance only during that service's approved cutover, after
the previous host's tunnel stops. Before rollback, reconcile new database writes and stock snapshots.
For Link Fragments, drain work and stop both writers, preserve both databases,
and transfer the latest consistent job history before reopening the route.
