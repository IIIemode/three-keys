# deve server kit

Copy only tracked sources for the first deploy: `git archive HEAD | ssh hetzner-n8n 'install -d -m 755 /opt/three-keys/app && tar -x -C /opt/three-keys/app'`, then run `deploy/deve/install.sh` as root on `hetzner-n8n`. The server must already contain root-only `/etc/three-keys/fal.env` and `/etc/three-keys/openai.env`.

For a redeploy, stop the four units, extract the archive into fresh `/opt/three-keys/app.new`, remove the previous `app.prev` (`rm -rf /opt/three-keys/app.prev`), then swap `app` to `app.prev` and `app.new` to `app` (`mv -T`), then rerun `deploy/deve/install.sh` (which reruns `pnpm install --frozen-lockfile`) and restart the units. Roll back by stopping the units, swapping `app` back with `app.prev`, rerunning `install.sh`, and restarting them.

Run `deploy/deve/push-keys.sh` from the Mac, then enable and start `three-keys-agent@claude`, `three-keys-agent@gpt`, and `three-keys-agent@gemini`. Check each with `systemctl status` and `journalctl`; each must report `ENS committee == Hedera treasury key`. Only then start `three-keys-proposer` and confirm all four with `systemctl is-active`.

Stop and roll back with `systemctl stop` and `systemctl disable` for all four units. After the hackathon remove `/etc/three-keys/*.env` and `/etc/three-keys/keys`. After a SIGKILL, a stale `/var/lib/three-keys/<agent>/worker.lock` may need deleting.
