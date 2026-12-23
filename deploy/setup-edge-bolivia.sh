#!/bin/bash
# iFascada Edge Agent — Bolivia Deployment Script
# Run as root on fresh Debian Bookworm install
set -euo pipefail

EDGE_USER="ifascada"
EDGE_HOME="/opt/ifascada"
ZONE="${1:-zona-1}"
SITE="${2:-planta-santa-cruz}"
AGENT_ID="edge-${ZONE}"

echo "=== iFascada Edge Agent Setup — ${ZONE} ==="

# System updates
apt-get update && apt-get upgrade -y
apt-get install -y curl gcc make pkg-config libudev-dev mosquitto mosquitto-clients git

# Create service user
useradd -r -s /bin/false "${EDGE_USER}" || true
usermod -aG dialout "${EDGE_USER}" || true

# Install Rust
if [ ! -f /home/${EDGE_USER}/.cargo/bin/rustc ]; then
  sudo -u "${EDGE_USER}" bash -c 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y'
fi

# Create directories
mkdir -p "${EDGE_HOME}/config" "${EDGE_HOME}/data"
chown -R "${EDGE_USER}:${EDGE_USER}" "${EDGE_HOME}"

# Build edge-agent
sudo -u "${EDGE_USER}" bash -c "
  source ~/.cargo/env
  cd ${EDGE_HOME}
  if [ ! -d ifascada ]; then
    git clone https://github.com/your-repo/ifascada.git
  fi
  cd ifascada
  cargo build --release -p edge-agent
  cp target/release/edge-agent /usr/local/bin/edge-agent
"

# Copy bootstrap config
if [ -f "${EDGE_HOME}/ifascada/crates/edge-agent/config/bootstrap.bolivia-${ZONE}.json" ]; then
  cp "${EDGE_HOME}/ifascada/crates/edge-agent/config/bootstrap.bolivia-${ZONE}.json" "${EDGE_HOME}/config/bootstrap.json"
fi
chown "${EDGE_USER}:${EDGE_USER}" "${EDGE_HOME}/config/bootstrap.json"

# Mosquitto config
cat > /etc/mosquitto/conf.d/ifascada.conf << 'EOF'
listener 1883 127.0.0.1
allow_anonymous true
persistence true
persistence_location /var/lib/mosquitto/
EOF
systemctl restart mosquitto
systemctl enable mosquitto

# Install systemd service
cp "${EDGE_HOME}/ifascada/deploy/ifascada-edge.service" /etc/systemd/system/ifascada-edge.service

# Update service with correct zone/site
sed -i "s|EDGE_AGENT=.*|EDGE_AGENT=${AGENT_ID}|" /etc/systemd/system/ifascada-edge.service
sed -i "s|MQTT_CLIENT_ID=.*|MQTT_CLIENT_ID=${AGENT_ID}|" /etc/systemd/system/ifascada-edge.service
sed -i "s|EDGE_SITE=.*|EDGE_SITE=${SITE}|" /etc/systemd/system/ifascada-edge.service

systemctl daemon-reload
systemctl enable ifascada-edge
systemctl start ifascada-edge

# Udev rules for FTDI adapters
cat > /etc/udev/rules.d/99-ifascada-serial.rules << 'EOF'
SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", MODE="0660", GROUP="dialout", SYMLINK+="ifascada-scale-%n"
EOF
udevadm control --reload-rules
udevadm trigger

echo "=== Setup complete ==="
echo "Zone: ${ZONE}"
echo "Agent: ${AGENT_ID}"
echo "Bootstrap: ${EDGE_HOME}/config/bootstrap.json"
echo "Logs: journalctl -u ifascada-edge -f"
echo ""
echo "Next steps:"
echo "  1. Edit ${EDGE_HOME}/config/bootstrap.json with correct serial ports"
echo "  2. Edit /etc/systemd/system/ifascada-edge.service with encryption secrets"
echo "  3. systemctl daemon-reload && systemctl restart ifascada-edge"
