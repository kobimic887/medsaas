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
| `convertstr` | 18001 | 8001 | convertSTR, **staging only** |
| `gromacs` | 18003 | 8003 | CPU-only GROMACS API, **staging only** |

`stockapi` replaces a direct plain-HTTP call to the stock API via `TANIMOTO_API_BASE`.
The [convertSTR tunnel](convertstr.env) serves only [staging](../../staging/README.md);
production keeps the application host's local converter on 8001. The
[GROMACS tunnel](gromacs.env) reaches the separate
[`compose.gromacs-staging.yml`](../compose.gromacs-staging.yml) service; production
has no GROMACS configuration.

On the application host the tunnel user is restricted: remote forwarding only,
no TTY or shell. Both the user's `PermitListen` and the active key's `permitlisten`
options must allow each exact loopback binding. The workstation's key and the
pinned application-host key live in `/home/pyxis/.ssh/` (host alias `pyxis-app`),
outside git. Install new instances disabled and enable at boot only after
qualification. Verify that both application processes use the stock API
tunnel and check the actual systemd environment file sources before editing.
Two hosts cannot hold the
same port: start an instance only during that service's approved cutover, after
the previous host's tunnel stops. Before rollback, reconcile new database writes and stock snapshots.
For Link Fragments, drain work and stop both writers, preserve both databases,
and transfer the latest consistent job history before reopening the route.
