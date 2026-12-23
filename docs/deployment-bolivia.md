# iFascada Deployment Guide — Bolivia (RS232 Scales)

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│  CENTRAL SERVER (cloud/on-prem)                                     │
│  docker-compose.scada.yml → TimescaleDB + Redis + Mosquitto + API  │
└──────────────────────────────┬──────────────────────────────────────┘
                               │ MQTT (TLS)
              ┌────────────────┼────────────────┐
              │                │                 │
   ┌──────────▼──────┐ ┌──────▼──────────┐ ┌────▼────────────┐
   │  EDGE ZONE A    │ │  EDGE ZONE B    │ │  EDGE ZONE C    │
   │  Mini PC (2×COM)│ │  Mini PC (2×COM)│ │  Mini PC (6×COM)│
   │  ifascada-edge  │ │  ifascada-edge  │ │  ifascada-edge  │
   │  + Mosquitto    │ │  + Mosquitto    │ │  + Mosquitto    │
   └──┬─────────┬────┘ └──┬─────────┬────┘ └──┬──────────┬───┘
      │         │          │         │          │          │
   Scale 1   Scale 2   Scale 3   Scale 4   Scale 5   Scale 6
   Scale 7   Scale 8   Scale 9   Scale 10  Scale 11  Scale 12
```

Each zone runs a local Mosquitto broker. The edge agent connects scales via RS232, publishes to local MQTT, and the central server subscribes.

---

## Bill of Materials (BOM) — 10 Scales, 2 Zones

### Option A: 2× Mini PC with 2 COM each (Recommended)

| Item | Qty | Unit Price (USD est.) | Total | Notes |
|------|-----|----------------------|-------|-------|
| **3nStar PC080WV** (i3, 4GB, 120GB SSD, 2×RS232, 2×LAN, fanless) | 2 | ~$350 | $700 | Contact Link Tecnología 360, Santa Cruz |
| **FTDI USB→RS232 adapter** (TTL-232R-RS232 or equivalent) | 6 | ~$15 | $90 | For scales 3-8; native COM handles scales 1-4 |
| **RS232 DB9 cable** (male-to-female, 2m) | 10 | ~$5 | $50 | One per scale |
| **UPS / Battery backup** (600VA) | 2 | ~$60 | $120 | Critical — power outages in Bolivia |
| **Ethernet switch** (5-port gigabit) | 2 | ~$25 | $50 | One per zone |
| **CAT6 Ethernet cable** (10m) | 4 | ~$5 | $20 | Mini PC → switch → router |
| **USB hub** (powered, 4-port) | 2 | ~$15 | $30 | If more USB adapters needed |
| **DIN rail / VESA mount kit** | 2 | ~$10 | $20 | For panel mounting |
| **Total Option A** | | | **~$1,080** | |

### Option B: 1× Industrial 6-COM PC

| Item | Qty | Unit Price (USD est.) | Total | Notes |
|------|-----|----------------------|-------|-------|
| **Industrial Mini PC i7** (6×COM, 8GB, 128GB SSD, Win10 IoT) | 1 | ~$600 | $600 | Facebook Marketplace Bolivia |
| **UPS / Battery backup** (1000VA) | 1 | ~$100 | $100 | Single point of failure — better UPS |
| **Ethernet switch** (5-port gigabit) | 1 | ~$25 | $25 | |
| **CAT6 Ethernet cable** (10m) | 2 | ~$5 | $10 | |
| **RS232 DB9 cable** (male-to-female, 2m) | 10 | ~$5 | $50 | |
| **DIN rail mount kit** | 1 | ~$10 | $10 | |
| **Total Option B** | | | **~$795** | |

### Option C: Hybrid (2× ASUS PN42 + FTDI adapters)

| Item | Qty | Unit Price (USD est.) | Total | Notes |
|------|-----|----------------------|-------|-------|
| **ASUS ExpertCenter PN42** (N100, 16GB, 128GB NVMe, 1×COM, fanless) | 2 | ~$400 | $800 | Import via Ubuy/AliExpress |
| **Moxa NPort IA5150** (1×RS232→Ethernet) | 6 | ~$200 | $1,200 | Overkill but rock-solid |
| **Total Option C** | | | **~$2,000** | Only if budget allows |

### Recommended: **Option A** (2× 3nStar PC080WV)

Best balance of local availability, redundancy, and cost. Each zone is independent — if one mini PC fails, only 4-5 scales are affected.

---

## Bootstrap Configuration — 10 Scales

Create `config/bootstrap.json` on each edge mini PC.

### Zone A (5 scales: COM3, COM4, USB0, USB1, USB2)

```json
{
  "connections": [
    {
      "id": "conn_scale_z1_01",
      "name": "Balanza Zona1 Linea1",
      "driver_type": "SerialAscii",
      "timeout_ms": 200,
      "reconnect_delay_ms": 1000,
      "max_retries": null,
      "transport": {
        "serial": {
          "port": "/dev/ttyS0",
          "baud_rate": 9600,
          "data_bits": 8,
          "stop_bits": 1,
          "parity": "N"
        },
        "frame": {
          "mode": "line",
          "terminator": "\r\n",
          "max_len": 128
        },
        "parser": {
          "regex": "^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$",
          "sign_group": 1,
          "value_group": 2,
          "unit_group": 3
        },
        "read_timeout_ms": 30,
        "tag_map": {
          "tag_scale_z1_01_compound": "scale:compound",
          "tag_scale_z1_01_raw": "scale:raw"
        }
      },
      "tags": [
        {
          "id": "tag_scale_z1_01_compound",
          "name": "Balanza Z1-L1 Compound",
          "device_id": "dev_scale_z1_01",
          "source": "scale:compound",
          "value_type": "string",
          "update_mode": "on_change"
        },
        {
          "id": "tag_scale_z1_01_raw",
          "name": "Balanza Z1-L1 Raw",
          "device_id": "dev_scale_z1_01",
          "source": "scale:raw",
          "value_type": "string",
          "update_mode": "on_change"
        }
      ]
    },
    {
      "id": "conn_scale_z1_02",
      "name": "Balanza Zona1 Linea2",
      "driver_type": "SerialAscii",
      "timeout_ms": 200,
      "reconnect_delay_ms": 1000,
      "max_retries": null,
      "transport": {
        "serial": {
          "port": "/dev/ttyS1",
          "baud_rate": 9600,
          "data_bits": 8,
          "stop_bits": 1,
          "parity": "N"
        },
        "frame": {
          "mode": "line",
          "terminator": "\r\n",
          "max_len": 128
        },
        "parser": {
          "regex": "^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$",
          "sign_group": 1,
          "value_group": 2,
          "unit_group": 3
        },
        "read_timeout_ms": 30,
        "tag_map": {
          "tag_scale_z1_02_compound": "scale:compound"
        }
      },
      "tags": [
        {
          "id": "tag_scale_z1_02_compound",
          "name": "Balanza Z1-L2 Compound",
          "device_id": "dev_scale_z1_02",
          "source": "scale:compound",
          "value_type": "string",
          "update_mode": "on_change"
        }
      ]
    },
    {
      "id": "conn_scale_z1_03",
      "name": "Balanza Zona1 Linea3",
      "driver_type": "SerialAscii",
      "timeout_ms": 200,
      "reconnect_delay_ms": 1000,
      "max_retries": null,
      "transport": {
        "serial": {
          "port": "/dev/ttyUSB0",
          "baud_rate": 9600,
          "data_bits": 8,
          "stop_bits": 1,
          "parity": "N"
        },
        "frame": {
          "mode": "line",
          "terminator": "\r\n",
          "max_len": 128
        },
        "parser": {
          "regex": "^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$",
          "sign_group": 1,
          "value_group": 2,
          "unit_group": 3
        },
        "read_timeout_ms": 30,
        "tag_map": {
          "tag_scale_z1_03_compound": "scale:compound"
        }
      },
      "tags": [
        {
          "id": "tag_scale_z1_03_compound",
          "name": "Balanza Z1-L3 Compound",
          "device_id": "dev_scale_z1_03",
          "source": "scale:compound",
          "value_type": "string",
          "update_mode": "on_change"
        }
      ]
    },
    {
      "id": "conn_scale_z1_04",
      "name": "Balanza Zona1 Linea4",
      "driver_type": "SerialAscii",
      "timeout_ms": 200,
      "reconnect_delay_ms": 1000,
      "max_retries": null,
      "transport": {
        "serial": {
          "port": "/dev/ttyUSB1",
          "baud_rate": 9600,
          "data_bits": 8,
          "stop_bits": 1,
          "parity": "N"
        },
        "frame": {
          "mode": "line",
          "terminator": "\r\n",
          "max_len": 128
        },
        "parser": {
          "regex": "^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$",
          "sign_group": 1,
          "value_group": 2,
          "unit_group": 3
        },
        "read_timeout_ms": 30,
        "tag_map": {
          "tag_scale_z1_04_compound": "scale:compound"
        }
      },
      "tags": [
        {
          "id": "tag_scale_z1_04_compound",
          "name": "Balanza Z1-L4 Compound",
          "device_id": "dev_scale_z1_04",
          "source": "scale:compound",
          "value_type": "string",
          "update_mode": "on_change"
        }
      ]
    },
    {
      "id": "conn_scale_z1_05",
      "name": "Balanza Zona1 Linea5",
      "driver_type": "SerialAscii",
      "timeout_ms": 200,
      "reconnect_delay_ms": 1000,
      "max_retries": null,
      "transport": {
        "serial": {
          "port": "/dev/ttyUSB2",
          "baud_rate": 9600,
          "data_bits": 8,
          "stop_bits": 1,
          "parity": "N"
        },
        "frame": {
          "mode": "line",
          "terminator": "\r\n",
          "max_len": 128
        },
        "parser": {
          "regex": "^\\s*([+-])?\\s*(\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)\\s*$",
          "sign_group": 1,
          "value_group": 2,
          "unit_group": 3
        },
        "read_timeout_ms": 30,
        "tag_map": {
          "tag_scale_z1_05_compound": "scale:compound"
        }
      },
      "tags": [
        {
          "id": "tag_scale_z1_05_compound",
          "name": "Balanza Z1-L5 Compound",
          "device_id": "dev_scale_z1_05",
          "source": "scale:compound",
          "value_type": "string",
          "update_mode": "on_change"
        }
      ]
    }
  ]
}
```

### Zone B (5 scales — same structure, different ports and IDs)

Duplicate the Zone A config and change:
- All `z1` → `z2` in IDs, names, device_ids
- Ports: `/dev/ttyS0`→`/dev/ttyS0`, `/dev/ttyS1`→`/dev/ttyS1`, `/dev/ttyUSB0`→`/dev/ttyUSB0`, etc.
- Each zone's USB adapters map to the same `/dev/ttyUSB*` names since they're on different physical machines

---

## Linux Deployment

### 1. Install Debian Bookworm (minimal)

On each 3nStar PC080WV:

```bash
# Flash Debian 12 Bookworm netinst to USB
# During install: select only "SSH server" and "standard system utilities"
# After first boot:
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl gcc make pkg-config libudev-dev
```

### 2. Install Rust

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source ~/.cargo/env
```

### 3. Build edge-agent natively

```bash
cd /opt
git clone https://github.com/your-repo/ifascada.git
cd ifascada
cargo build --release -p edge-agent
sudo cp target/release/edge-agent /usr/local/bin/
```

### 4. Create systemd service

```bash
sudo tee /etc/systemd/system/ifascada-edge.service > /dev/null << 'EOF'
[Unit]
Description=iFascada Edge Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ifascada
Group=ifascada
WorkingDirectory=/opt/ifascada
Environment=RUST_LOG=info,edge_agent=info
Environment=EDGE_MQTT_ENABLED=true
Environment=EDGE_SITE=planta-santa-cruz
Environment=EDGE_AGENT=edge-zona-1
Environment=MQTT_CLIENT_ID=edge-zona-1
Environment=MQTT_HOST=127.0.0.1
Environment=MQTT_PORT=1883
Environment=EDGE_BOOTSTRAP_PATH=/opt/ifascada/config/bootstrap.json
Environment=MQTT_OUTBOX_PATH=/opt/ifascada/data/mqtt_outbox.db
Environment=EDGE_TICKET_SEQUENCE_PATH=/opt/ifascada/data/ticket_sequence.db
Environment=MQTT_OUTBOX_ENCRYPTION_SECRET=<CHANGE_ME>
Environment=MQTT_OUTBOX_HMAC_SECRET=<CHANGE_ME>
ExecStart=/usr/local/bin/edge-agent
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

# Create service user
sudo useradd -r -s /bin/false ifascada
sudo mkdir -p /opt/ifascada/data
sudo chown -R ifascada:ifascada /opt/ifascada

# Install local Mosquitto
sudo apt install -y mosquitto mosquitto-clients
sudo tee /etc/mosquitto/conf.d/ifascada.conf > /dev/null << 'EOF'
listener 1883 127.0.0.1
allow_anonymous true
persistence true
persistence_location /var/lib/mosquitto/
EOF
sudo systemctl restart mosquitto
sudo systemctl enable mosquitto

# Enable and start edge agent
sudo systemctl daemon-reload
sudo systemctl enable ifascada-edge
sudo systemctl start ifascada-edge
```

### 5. Configure serial port permissions

```bash
# Add user to dialout group for serial access
sudo usermod -aG dialout ifascada

# For USB adapters (FTDI), create udev rule for stable naming
sudo tee /etc/udev/rules.d/99-ifascada-serial.rules > /dev/null << 'EOF'
# FTDI USB adapters — stable naming by serial number
SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", MODE="0660", GROUP="dialout", SYMLINK+="ifascada-scale-%n"
EOF

sudo udevadm control --reload-rules
sudo udevadm trigger
```

### 6. Verify

```bash
# Check service status
sudo systemctl status ifascada-edge

# Check MQTT is receiving data
mosquitto_sub -h 127.0.0.1 -t 'scada/#' -v

# Check serial ports
ls -la /dev/ttyS* /dev/ttyUSB*

# Check outbox health
ls -la /opt/ifascada/data/mqtt_outbox.db
```

---

## Adding Future Sensors

### Modbus RTU sensor (RS485 bus)

Add a new `connection` block to `bootstrap.json`:

```json
{
  "id": "conn_modbus_temp",
  "name": "Temperature Sensors Bus",
  "driver_type": "ModbusRTU",
  "timeout_ms": 1500,
  "reconnect_delay_ms": 1000,
  "transport": {
    "serial": {
      "port": "/dev/ttyUSB3",
      "baud_rate": 9600,
      "data_bits": 8,
      "stop_bits": 1,
      "parity": "N"
    },
    "device_unit_map": {
      "dev_temp_sensor_01": 1,
      "dev_temp_sensor_02": 2
    }
  },
  "tags": [
    {
      "id": "tag_temp_01",
      "name": "Temperature Sensor 01",
      "device_id": "dev_temp_sensor_01",
      "source": "hr:0:f32",
      "value_type": "float",
      "update_mode": "polling",
      "interval_ms": 2000
    },
    {
      "id": "tag_temp_02",
      "name": "Temperature Sensor 02",
      "device_id": "dev_temp_sensor_02",
      "source": "hr:0:f32",
      "value_type": "float",
      "update_mode": "polling",
      "interval_ms": 2000
    }
  ]
}
```

### Modbus TCP sensor (Ethernet)

```json
{
  "id": "conn_modbus_tcp_flow",
  "name": "Flow Meter Ethernet",
  "driver_type": "ModbusTCP",
  "timeout_ms": 1500,
  "reconnect_delay_ms": 1000,
  "transport": {
    "host": "192.168.1.50",
    "port": 502,
    "device_unit_map": {
      "dev_flow_meter": 1
    }
  },
  "tags": [
    {
      "id": "tag_flow_rate",
      "name": "Flow Rate",
      "device_id": "dev_flow_meter",
      "source": "hr:0:f32",
      "value_type": "float",
      "update_mode": "polling",
      "interval_ms": 1000
    }
  ]
}
```

**No code changes required** — just add the connection and tags to the JSON config, then restart the edge agent service.

---

## Uptime Monitoring

### Health check via MQTT

The edge agent publishes health to `scada/{site}/{agent}/health` every 30 seconds (configurable via `MQTT_HEALTH_PUBLISH_INTERVAL_SECS`).

### systemd watchdog

```bash
# Add to [Service] section:
WatchdogSec=60
NotifyAccess=all
```

### Log monitoring

```bash
# Follow edge agent logs
sudo journalctl -u ifascada-edge -f

# Check for serial disconnections
sudo journalctl -u ifascada-edge | grep -i "disconnect\|reconnect\|serial"
```

### UPS integration

```bash
# Install NUT (Network UPS Tools)
sudo apt install -y nut

# Configure for your UPS model
sudo tee /etc/nut/ups.conf > /dev/null << 'EOF'
[local-ups]
    driver = usbhid-ups
    port = auto
    desc = "UPS for Edge Zone 1"
EOF

# Shutdown gracefully on low battery
sudo tee /etc/nut/upsmon.conf > /dev/null << 'EOF'
MONITOR local-ups@localhost 1 upsmon pass master
SHUTDOWNCMD "/bin/systemctl stop ifascada-edge && /sbin/shutdown -h +0"
EOF
```
