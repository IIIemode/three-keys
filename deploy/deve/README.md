# Public web room: deployment

The web release is deliberately separate from the agent tree. Agents and the proposer run from `/opt/three-keys/app`; the web room runs from `/opt/three-keys/web` (`web.new` while a release is prepared, `web.prev` for rollback). It has its own `pnpm install --frozen-lockfile`; Node is shared at `/opt/three-keys/node`. The browser client is built on the Mac (`apps/web/public/dist` is not in git) and shipped ready; Vite never runs on the server.

Runtime facts (`deploy/web.json`): the service runs as `tk-web`, binds `172.20.0.1:8795` (the Docker bridge address, never a public interface), keeps state in `/var/lib/three-keys/web` (`visitors.json`, `create-attempts.json`, `ip-counts.json`), and reads only one key, the sponsor key at `/etc/three-keys/keys/web/hedera.key`. No agent key, no `HEDERA_OPERATOR_KEY` and no environment file reaches this unit; the proposer's limits are read from `deploy/proposer.json` inside the web tree. Public URL: `https://threekeys.deven8n.com` (A record to the server, no AAAA). The first name, `threekeys.204-168-213-187.sslip.io`, stays as a permanent redirect so old links keep working.

Per-IP quota exemption (optional, outside git): `quotaExemptPath` in `deploy/web.json` points at `/etc/three-keys/web-quota-exempt.json`, shaped like `deploy/web-quota-exempt.example.json` (`{"addresses": ["<ip or cidr>"]}`). Addresses listed there skip only the per-IP account quota (`accountsPerIpPerDay`); the global hourly and daily quotas still apply, and unlike `trustedProxies` they gain no trust for `X-Forwarded-For`. The file lives on the server only, so an operator address never reaches the public repository; a release does not touch it. No file means no exemption, a malformed one stops the start, and the start log shows only how many addresses were read. Install it as `root:tk-web 0640`, restart `three-keys-web`; delete it and restart to lift the exemption.

## First run

1. `bash deploy/deve/deploy-web.sh init` - creates user `tk-web`, `/var/lib/three-keys/web` (700) and `/etc/three-keys/keys/web` (500). Idempotent.
2. `bash deploy/deve/push-keys.sh web` - copies only `~/.config/three-keys/keys/web-sponsor.key` to `/etc/three-keys/keys/web/hedera.key` (400, `tk-web`). It does not touch the agent keys. The sponsor account (`0.0.11724508`) must hold at least 20 HBAR: health fails below that.
3. Caddy: add the block below and reload.
4. ufw: allow the bridge only.
5. `bash deploy/deve/deploy-web.sh deploy`.

Caddy (the server's Caddy gets the certificate itself; add the block only after the A record resolves, or ACME backs off):

```
threekeys.deven8n.com {
    reverse_proxy 172.20.0.1:8795
}

threekeys.204-168-213-187.sslip.io {
    redir https://threekeys.deven8n.com{uri} permanent
}
```

Caddy reaches the host through the `charforge-net` bridge gateway (`172.20.0.1`). Allow exactly that traffic and nothing else (`<bridge>` is `br-` plus the first 12 characters of `docker network inspect charforge-net -f '{{.Id}}'`):

```
ufw allow in on <bridge> from 172.20.0.0/16 to 172.20.0.1 port 8795 proto tcp
```

`trustedProxies` is `172.20.0.0/16`: only a peer from that range may set `X-Forwarded-For`, and the rightmost hop that is not a proxy is the client address used for the per-IP limits. A client that appears as a Docker-internal address (Docker can hide IPv6 clients behind the gateway) gets no per-IP quota; the global account limits still apply. The deployed name has no AAAA record, so IPv4 clients reach Caddy with their real address; an IPv6 client would be hidden behind the gateway and share only the global limits.

## Deploy

`bash deploy/deve/deploy-web.sh deploy` (or no argument) is fail-closed:

1. local gate: clean `git status`, `pnpm check`, client build;
2. server preconditions answered yes/no: user `tk-web`, sponsor key file, shared Node;
3. `git archive HEAD` plus `apps/web/public/dist` into `/opt/three-keys/web.new`, then `pnpm install --frozen-lockfile` there;
4. swap: old `web` becomes `web.prev` (an older `web.prev` is deleted first), `web.new` becomes `web`, the unit file is installed, `systemctl restart three-keys-web`;
5. smoke check for up to 120 s: `http://172.20.0.1:8795/api/time` on the server, then the public `/api/health`, printing each body. Health can be 503 in the first cycles (committee, indexer and heartbeat reads fill in within about a minute); the check passes on the first 200 and fails after 120 s, with the failing check named in the last body.

## Rollback

`bash deploy/deve/deploy-web.sh rollback` moves `web` to `web.failed`, puts `web.prev` back, restarts only `three-keys-web` and runs the same smoke check. Agents and the proposer are not touched.

## Monitoring

`GET /api/health` returns 200 only when every live invariant holds, otherwise 503 with `{ok, asOf, checks}` and a short `detail` per check: `ensCommittee` (ENS committee equals the treasury 2-of-3 key, last good ENS read under 15 minutes), `mirror` (indexer polled within 2 minutes, newest mirror transaction under 120 s), `heartbeats` (each agent's own signed pulse under 540 s, with `ageSec` and `sequence`), `balances` (sponsor, proposer operator, agent fee accounts, treasury). Point an uptime monitor at the public URL and alert on any non-200. `journalctl -u three-keys-web` shows only cycle names and error classes, never request bodies, keys or addresses of visitors.

## Agents and proposer

Copy only tracked sources for the first deploy: `git archive HEAD | ssh hetzner-n8n 'install -d -m 755 /opt/three-keys/app && tar -x -C /opt/three-keys/app'`, then run `deploy/deve/install.sh` as root on `hetzner-n8n`. The server must already contain root-only `/etc/three-keys/fal.env` and `/etc/three-keys/openai.env`; `/etc/three-keys/proposer.env`, written later by `push-keys.sh`, gets the same owner and mode check on every run once it exists.

For a redeploy, keep the committee running while the release is prepared:

1. Locally extract `git archive HEAD` into an empty directory, then run `pnpm install --frozen-lockfile` and `pnpm check` there.
2. On the server remove the previous rollback point (`rm -rf /opt/three-keys/app.prev`; the live `app` stays untouched), extract into `/opt/three-keys/app.new` and run `deploy/deve/install.sh --deps-only /opt/three-keys/app.new`; old units keep running.
3. Run `topup-fees --to 60` before enabling heartbeats. Stop only proposer, then run `node --experimental-transform-types --import scripts/setup/ts-resolve.mjs scripts/setup/check-open-schedules.ts` to confirm via the mirror that there are no open treasury schedules.
4. Swap `app` to `app.prev` and `app.new` to `app` with `mv -T` (running processes keep their loaded code), then immediately run `deploy/deve/install.sh` (units and checks; dependencies are already installed). `app.prev` stays as the rollback point until the next release.
5. Restart agents one at a time, waiting for `ENS committee == Hedera treasury key` in `journalctl` after each; start proposer last.

For rollback, stop proposer, wait for no open treasury schedule, reverse the `mv -T` operations, rerun `install.sh`, restart agents one at a time with the same journal check, then start proposer.

Run `deploy/deve/push-keys.sh` from the Mac, then enable and start `three-keys-agent@claude`, `three-keys-agent@gpt`, and `three-keys-agent@gemini`. Check each with `systemctl status` and `journalctl`; each must report `ENS committee == Hedera treasury key`. Only then start `three-keys-proposer` and confirm all four with `systemctl is-active`.

Stop and roll back with `systemctl stop` and `systemctl disable` for all four units. After the hackathon remove `/etc/three-keys/*.env` and `/etc/three-keys/keys`. After a SIGKILL, a stale `/var/lib/three-keys/<agent>/worker.lock` may need deleting.
