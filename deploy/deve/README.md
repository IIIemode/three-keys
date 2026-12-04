# deve server kit

## Public web room

The web release is deliberately separate at `/opt/three-keys/web`; it never shares an agent tree or its environment files. First run: `deploy/deve/deploy-web.sh init`, `deploy/deve/push-keys.sh web`, then install and enable `three-keys-web.service`. Deploy with `deploy/deve/deploy-web.sh`; reverse the two release directories with `deploy/deve/deploy-web.sh rollback`.

Configure Caddy with `reverse_proxy 172.20.0.1:<bindPort>`. Permit only the Docker bridge with `ufw allow in on <charforge-net bridge> from 172.20.0.0/16 to 172.20.0.1 port <bindPort> proto tcp`. Monitor the public `/api/health`; a 503 means an invariant is failing, not merely that the process is alive.

Copy only tracked sources for the first deploy: `git archive HEAD | ssh hetzner-n8n 'install -d -m 755 /opt/three-keys/app && tar -x -C /opt/three-keys/app'`, then run `deploy/deve/install.sh` as root on `hetzner-n8n`. The server must already contain root-only `/etc/three-keys/fal.env` and `/etc/three-keys/openai.env`.

For a redeploy, keep the committee running while the release is prepared:

1. Locally extract `git archive HEAD` into an empty directory, then run `pnpm install --frozen-lockfile` and `pnpm check` there.
2. On the server remove the previous rollback point (`rm -rf /opt/three-keys/app.prev`; the live `app` stays untouched), extract into `/opt/three-keys/app.new` and run `deploy/deve/install.sh --deps-only /opt/three-keys/app.new`; old units keep running.
3. Run `topup-fees --to 60` before enabling heartbeats. Stop only proposer, then run `node --experimental-transform-types --import scripts/setup/ts-resolve.mjs scripts/setup/check-open-schedules.ts` to confirm via the mirror that there are no open treasury schedules.
4. Swap `app` to `app.prev` and `app.new` to `app` with `mv -T` (running processes keep their loaded code), then immediately run `deploy/deve/install.sh` (units and checks; dependencies are already installed). `app.prev` stays as the rollback point until the next release.
5. Restart agents one at a time, waiting for `ENS committee == Hedera treasury key` in `journalctl` after each; start proposer last.

For rollback, stop proposer, wait for no open treasury schedule, reverse the `mv -T` operations, rerun `install.sh`, restart agents one at a time with the same journal check, then start proposer.

Run `deploy/deve/push-keys.sh` from the Mac, then enable and start `three-keys-agent@claude`, `three-keys-agent@gpt`, and `three-keys-agent@gemini`. Check each with `systemctl status` and `journalctl`; each must report `ENS committee == Hedera treasury key`. Only then start `three-keys-proposer` and confirm all four with `systemctl is-active`.

Stop and roll back with `systemctl stop` and `systemctl disable` for all four units. After the hackathon remove `/etc/three-keys/*.env` and `/etc/three-keys/keys`. After a SIGKILL, a stale `/var/lib/three-keys/<agent>/worker.lock` may need deleting.
