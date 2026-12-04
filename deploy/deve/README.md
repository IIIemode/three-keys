# Public web room

The web release is deliberately separate from the agent tree: `/opt/three-keys/web` is the live release, with `web.new` during deployment and `web.prev` for rollback. It has its own frozen `pnpm install`; Node is shared at `/opt/three-keys/node`. Build `apps/web/public/dist` locally—Vite never runs on the server.

First run is `deploy-web.sh init`, then `push-keys.sh web`, install the `three-keys-web.service` unit and enable it. The only web key is the sponsor key at `/etc/three-keys/keys/web/hedera.key`, readable by `tk-web`; no agent environment or agent key is copied into this tree.

Configure Caddy with:

```
reverse_proxy 172.20.0.1:<bindPort>
```

Permit the bridge only:

```
ufw allow in on <charforge-net bridge> from 172.20.0.0/16 to 172.20.0.1 port <bindPort> proto tcp
```

Deploy with `deploy-web.sh deploy` (or no argument). It runs the local checks and build, prepares `web.new`, atomically swaps it in, then retries `/api/time` and the public health endpoint for up to 120 seconds. A health 503 is useful diagnostic output: it means a live invariant (ENS, mirror, heartbeat, or balance) is failing. Roll back with `deploy-web.sh rollback`, which restores `web.prev` and restarts only the web service.
