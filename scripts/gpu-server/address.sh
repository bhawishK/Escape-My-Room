#!/usr/bin/env bash
# Prints the address the phone and the headset open: the tunnel's current trycloudflare.com link,
# which changes each time the tunnel service starts (#139).
set -euo pipefail

# The running tunnel says its own address on its local status page: cloudflared, started without
# --metrics, serves it on the first free port of 20241-20245. This works however long it has run;
# the journal below loses the address once its start-up lines are rotated away.
address=""
for port in 20241 20242 20243 20244 20245; do
  host=$(curl -s -m 2 "http://127.0.0.1:$port/quicktunnel" 2>/dev/null \
    | grep -oE '[a-z0-9-]+\.trycloudflare\.com' || true)
  if [[ -n "$host" ]]; then
    address="https://$host"
    break
  fi
done

if [[ -z "$address" ]]; then
  address=$(journalctl -u escape-room-tunnel --no-pager -o cat 2>/dev/null \
    | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n1 || true)
fi
if [[ -z "$address" ]]; then
  echo "No tunnel address yet. Check the tunnel: systemctl status escape-room-tunnel" >&2
  exit 1
fi
echo "$address"
