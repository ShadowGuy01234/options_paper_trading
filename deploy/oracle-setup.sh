#!/usr/bin/env bash
set -euo pipefail

# Oracle Cloud Always Free VM.Standard.A1.Flex (2 OCPU / 12 GB RAM / arm64) deployment helper.
# Idempotent setup for Ubuntu 22.04/24.04 ARM64 or Oracle Linux 8/9 ARM64.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Architecture: $(uname -m) | OS: $(. /etc/os-release && echo "${PRETTY_NAME:-unknown}")"

install_docker() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    echo "==> Docker & Compose v2 already installed."
    return
  fi

  echo "==> Installing Docker Engine + Compose v2..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y ca-certificates curl gnupg lsb-release openssl
    sudo install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
    sudo chmod a+r /etc/apt/keyrings/docker.gpg
    echo \
      "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
      $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
    sudo apt-get update -y
    sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y dnf-plugins-core openssl curl
    sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo || true
    sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
  else
    echo "Unsupported package manager. Install Docker + Compose v2 manually." >&2
    exit 1
  fi

  sudo systemctl enable --now docker
  if [ -n "${SUDO_USER:-}" ]; then
    sudo usermod -aG docker "$SUDO_USER" || true
  elif [ "$(id -u)" -ne 0 ]; then
    sudo usermod -aG docker "$USER" || true
  fi
}

open_firewall_ports() {
  echo "==> Opening TCP ports 80 and 443 in OS firewall..."
  if command -v firewall-cmd >/dev/null 2>&1 && sudo systemctl is-active --quiet firewalld; then
    sudo firewall-cmd --permanent --add-service=http
    sudo firewall-cmd --permanent --add-service=https
    sudo firewall-cmd --reload
  fi

  if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -qi "Status: active"; then
    sudo ufw allow 80/tcp
    sudo ufw allow 443/tcp
  fi

  # Oracle Cloud Ubuntu images enforce persistent iptables REJECT rules ahead of Docker chains
  if command -v iptables >/dev/null 2>&1; then
    for port in 80 443; do
      if ! sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT >/dev/null 2>&1; then
        reject_line="$(sudo iptables -L INPUT --line-numbers | awk '/REJECT/{print $1; exit}')"
        if [ -n "${reject_line:-}" ]; then
          sudo iptables -I INPUT "$reject_line" -m state --state NEW -p tcp --dport "$port" -j ACCEPT
        else
          sudo iptables -A INPUT -m state --state NEW -p tcp --dport "$port" -j ACCEPT
        fi
      fi
    done
    if command -v netfilter-persistent >/dev/null 2>&1; then
      sudo netfilter-persistent save || true
    elif [ -d /etc/iptables ]; then
      sudo iptables-save | sudo tee /etc/iptables/rules.v4 >/dev/null || true
    fi
  fi
}

configure_env() {
  if [ ! -f .env ]; then
    cp .env.example .env
    echo "==> Created .env from .env.example"
  fi

  set_kv() {
    local key="$1"
    local val="$2"
    local esc_val
    esc_val="$(printf '%s' "$val" | sed 's/[&|\\]/\\&/g')"
    if grep -q "^${key}=" .env; then
      sed -i.bak "s|^${key}=.*|${key}=${esc_val}|" .env && rm -f .env.bak
    else
      echo "${key}=${val}" >> .env
    fi
  }

  local cur_jwt
  cur_jwt="$(grep '^JWT_SECRET=' .env | cut -d= -f2- || true)"
  if [ -z "$cur_jwt" ] || [[ "$cur_jwt" == replace-with-* ]]; then
    set_kv "JWT_SECRET" "$(openssl rand -hex 32)"
    echo "==> Generated random 64-char JWT_SECRET."
  fi

  local cur_pg
  cur_pg="$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2- || true)"
  if [ -z "$cur_pg" ] || [ "$cur_pg" = "paper_trade_secret" ]; then
    local pg_pass
    pg_pass="$(openssl rand -hex 16)"
    set_kv "POSTGRES_PASSWORD" "$pg_pass"
    set_kv "DATABASE_URL" "postgres://paper_trade:${pg_pass}@postgres:5432/paper_trade"
    echo "==> Generated random POSTGRES_PASSWORD."
  fi

  local cur_internal
  cur_internal="$(grep '^INTERNAL_SERVICE_TOKEN=' .env | cut -d= -f2- || true)"
  if [ -z "$cur_internal" ]; then
    set_kv "INTERNAL_SERVICE_TOKEN" "$(openssl rand -hex 24)"
    echo "==> Generated random INTERNAL_SERVICE_TOKEN."
  fi

  local cur_app
  cur_app="$(grep '^APP_PASSWORD=' .env | cut -d= -f2- || true)"
  if [ -z "$cur_app" ] || [ "$cur_app" = "change-me-strong-password" ] || [ "$cur_app" = "papertrade-dev" ]; then
    if [ -t 0 ]; then
      read -r -s -p "Set login password for terminal user 'trader' (leave empty to auto-generate): " user_pass
      echo ""
      if [ -z "$user_pass" ]; then
        user_pass="$(openssl rand -base64 14 | tr -d '/+=')"
        echo "==> Auto-generated APP_PASSWORD and saved to .env (chmod 600)."
      fi
      set_kv "APP_PASSWORD" "$user_pass"
    else
      local gen_pass
      gen_pass="$(openssl rand -base64 14 | tr -d '/+=')"
      set_kv "APP_PASSWORD" "$gen_pass"
      echo "==> Auto-generated APP_PASSWORD and saved to .env (chmod 600)."
    fi
  fi
  chmod 600 .env

  if [ -t 0 ]; then
    local cur_site
    cur_site="$(grep '^SITE_ADDRESS=' .env | cut -d= -f2- || echo ':80')"
    read -r -p "Domain for HTTPS or ':80' for IP-only [${cur_site}]: " site_in
    if [ -n "$site_in" ]; then
      set_kv "SITE_ADDRESS" "$site_in"
    fi
  fi
}

compose_cmd() {
  if docker ps >/dev/null 2>&1; then
    COMPOSE_PARALLEL_LIMIT=2 docker compose "$@"
  else
    COMPOSE_PARALLEL_LIMIT=2 sudo -E docker compose "$@"
  fi
}

install_docker
open_firewall_ports
configure_env

echo "==> Building images (parallel limit 2 for 2-OCPU Ampere VM)..."
compose_cmd build
compose_cmd --profile tools build db-tools

echo "==> Starting Postgres & Redis..."
compose_cmd up -d postgres redis

echo "==> Running DB migrations & seeding latest NSE session for Replay..."
compose_cmd --profile tools run --rm db-tools npm run migrate
compose_cmd --profile tools run --rm db-tools npm run seed:replay || echo "Warning: seed:replay skipped (NSE unreachable right now); you can re-run later."

echo "==> Starting full paper trading stack..."
compose_cmd up -d

if [ -d "$HOME/.docker" ]; then
  sudo chown -R "$(id -u):$(id -g)" "$HOME/.docker" || true
fi

echo "==> Waiting briefly for /healthz check..."
for _ in 1 2 3 4 5 6; do
  if curl -fsS http://127.0.0.1/healthz >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

compose_cmd ps
pub_ip="$(curl -fsS --max-time 3 https://checkip.amazonaws.com 2>/dev/null || echo 'YOUR_OCI_PUBLIC_IP')"
site_cfg="$(grep '^SITE_ADDRESS=' .env | cut -d= -f2- || echo ':80')"
echo ""
echo "Deployment ready!"
if [ "$site_cfg" = ":80" ]; then
  echo "  URL: http://${pub_ip}"
else
  echo "  URL: https://${site_cfg}"
fi
echo "  User: $(grep '^APP_USERNAME=' .env | cut -d= -f2- || echo 'trader')"
echo "  Check .env for APP_PASSWORD / optional GEMINI_API_KEY."
