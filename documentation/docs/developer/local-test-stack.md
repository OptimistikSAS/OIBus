---
displayed_sidebar: developerSidebar
sidebar_position: 6
---

import DownloadButton from '../../src/components/DownloadButton';

# Local Test Stack

The repository ships a `docker-compose.yml` at its root that spins up a complete set of protocol
servers and simulators so you can develop and test OIBus connectors without access to real industrial
equipment. This page documents every service, what it simulates, how to configure it, and how to bring
it up.

## Quick Start {#quick-start}

The easiest way to start the stack is via the npm scripts defined in `backend/package.json`.
Run them from the `backend/` directory:

```bash
# IoT protocol servers only (OPC UA, Modbus, MQTT, BACnet)
npm run docker:iot

# IoT servers + database servers + simulator (recommended for connector development)
npm run docker:simulator

# PostgreSQL + InfluxDB
npm run docker:database

# FTP / SFTP servers only
npm run docker:ftp

# Syslog test receiver only
npm run docker:logging

# Squid forward proxy (with auth) only
npm run docker:proxy

# Full development stack: IoT + simulator + database
npm run docker:dev

# Everything including OIBus runtime and nginx
npm run docker:all

# Tear down all containers
npm run docker:down
```

You can also invoke Docker Compose directly if you need a custom combination of profiles:

```bash
docker compose --profile iot --profile database --profile simulator up -d
```

Services are grouped into **Docker Compose profiles**:

| Profile     | Services                                                        |
| ----------- | --------------------------------------------------------------- |
| `iot`       | `opcua-server`, `modbus-server`, `mqtt-broker`, `bacnet-server` |
| `simulator` | `simulator`                                                     |
| `database`  | `postgres`, `influxdb`                                          |
| `ftp`       | `ftp-server`, `sftp-server`                                     |
| `logging`   | `syslog-server`                                                 |
| `proxy`     | `squid-proxy`                                                   |
| `oibus`     | `oibus`, `nginx`                                                |

:::note Profile independence
The `simulator` profile requires the `iot` and `database` profile services to be running (Modbus
server, MQTT broker, InfluxDB and PostgreSQL). Always start them together: `--profile iot --profile
database --profile simulator` (or use `npm run docker:simulator`, which does this automatically).

The simulator also generates [rolling CSV files](#ftp--sftp-threads) on the FTP and SFTP servers, but
only while the `ftp` profile is up. Add `--profile ftp` to your command if you need those files.
:::

All services share the internal bridge network `oibus-network`. Ports are forwarded to `localhost` so
OIBus running outside Docker (i.e. `npm start` in the `backend/` directory) can reach them directly.

---

## Services {#services}

### OPC UA® Server — `opcua-server` {#opc-ua-server--opcua-server}

| Property    | Value                                                               |
| ----------- | ------------------------------------------------------------------- |
| **Image**   | `python:3.14-slim` running `docker/opcua/opcua_server.py` (asyncua) |
| **Port**    | `50000` (OPC UA TCP)                                                |
| **Config**  | `docker/opcua/nodes_config.json`                                    |
| **History** | SQLite, in the `opcua-history` Docker volume                        |

A small OPC UA server built on [asyncua](https://github.com/FreeOpcUa/opcua-asyncio), exposing the nodes
defined in `nodes_config.json` under the `OIBus` folder of the Objects root. Every node has a Description,
a simulated value and history; analog nodes are typed `AnalogItemType` and carry the `EngineeringUnits`
and `EURange` properties, so OIBus's Explore and Configuration Workflows can read their unit and range.

**Nodes** (folder `OIBus`):

| Node ID | Name            | Data type | Unit    | EURange (min – max) | Simulation  | Parameters                          |
| ------- | --------------- | --------- | ------- | ------------------- | ----------- | ----------------------------------- |
| `1023`  | `Temperature`   | `Double`  | `°C`    | 0 – 50              | Random Walk | 18 – 28 °C, step 0.5, every 2 s     |
| `1024`  | `Pressure`      | `Double`  | `hPa`   | 950 – 1050          | Sine Wave   | 1013.25 ± 10 hPa, period 10 s       |
| `1025`  | `FlowRate`      | `Double`  | `L/min` | 0 – 100             | Random Walk | 40 – 60 L/min, step 1, every 3 s    |
| `1026`  | `Humidity`      | `Double`  | `%`     | 0 – 100             | Sine Wave   | 65 ± 15 %, period 15 s              |
| `1027`  | `RotationSpeed` | `Int32`   | `rpm`   | 0 – 3000            | Random Walk | 1 200 – 1 800, step 50, every 2.5 s |
| `1028`  | `PumpStatus`    | `Boolean` | —       | —                   | Square Wave | period 20 s                         |
| `1029`  | `Voltage`       | `Double`  | `V`     | 200 – 240           | Random Walk | 210 – 230 V, step 0.5, every 2 s    |
| `1030`  | `Current`       | `Double`  | `A`     | 0 – 32              | Sine Wave   | 15.2 ± 2 A, period 12 s             |

Node IDs follow the OPC UA namespace `ns=3;i=<NodeId>`. The OPC UA address of temperature, for
example, is `ns=3;i=1023`. To add a node, append it to `nodes_config.json` (`EngineeringUnits` takes a
[UNECE code](https://reference.opcfoundation.org/Core/Part8/v105/docs/5.6.3), a display name and a
description; `EngineeringUnits` and `EURange` are both optional) and recreate the container.

**Historian support:** every node is historized and answers raw `HistoryRead` requests, making the
server suitable to test OIBus history-query mode. History is persisted in the `opcua-history` volume, so
it survives restarts, and is capped per node:

| Variable                        | Default  | Effect                                              |
| ------------------------------- | -------- | --------------------------------------------------- |
| `OPCUA_HISTORY_MAX_VALUES`      | `100000` | Max values kept per node — the oldest are dropped   |
| `OPCUA_HISTORY_RETENTION_HOURS` | `168`    | Values older than this are dropped too (`0`: never) |

Whichever limit is reached first applies. Run `docker volume rm oibus_opcua-history` (container
stopped) to start again from an empty history.

**Authentication:** anonymous access is disabled. Use the credentials configured via the environment
variables `OPCUA_DEFAULT_PASSWORD` (default `pass`) and `OPCUA_ADMIN_PASSWORD` (default `pass`), with
the usernames `oibus` and `admin` respectively (set in `docker-compose.yml`).

**Connecting from OIBus:** create a South OPC UA connector with the following settings:

| Setting             | Value                                   |
| ------------------- | --------------------------------------- |
| **URL**             | `opc.tcp://localhost:50000`             |
| **Security mode**   | `none` (or `sign` / `sign-and-encrypt`) |
| **Security policy** | `none` (or `basic256-sha256`, …)        |
| **Authentication**  | `basic`                                 |
| **Username**        | `oibus`                                 |
| **Password**        | `pass` (or `$OPCUA_DEFAULT_PASSWORD`)   |

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/opcua-item-list.csv">Download item list (CSV)</DownloadButton>
</div>

---

### Modbus Server — `modbus-server` {#modbus-server--modbus-server}

| Property   | Value                                                               |
| ---------- | ------------------------------------------------------------------- |
| **Image**  | [`oitc/modbus-server`](https://hub.docker.com/r/oitc/modbus-server) |
| **Port**   | `5020` (Modbus TCP)                                                 |
| **Config** | `docker/modbus/server_config.json`                                  |

A lightweight Modbus TCP server. Its register map is declared in `server_config.json`. The server
accepts writes from any Modbus TCP client, so the [Simulator](#unified-simulator--simulator)
can dynamically update holding registers and coils in real time.

:::note server_config.json key numbering vs OIBus Address offset
The configuration file uses **1-based register keys** (`"1"`, `"2"`, …) because the server is
configured with `"zeroMode": false`. This is a detail of the server's config file format only —
Modbus TCP at the wire level is always 0-based, so the mapping is simply
`config key = protocol address + 1`.

This is independent of the [**Address offset**](../guide/south-connectors/modbus.mdx#connection-configuration)
setting in OIBus (Modbus vs JBus). When connecting OIBus to this server, keep the default
**Modbus** offset (no offset): OIBus sends 0-based protocol addresses, and the server resolves
them against its 1-based keys internally. The JBus offset would only be needed for devices that
expose 1-based addresses at the Modbus protocol level itself.
:::

**Initial register values** (overwritten by the simulator after it connects):

| Register type  | Protocol address | Initial value | Description               |
| -------------- | :--------------: | :-----------: | ------------------------- |
| Input Register |        0         |     `314`     | Firmware version (uint16) |
| Input Register |        1         |    `22136`    | Serial number — low word  |
| Input Register |        2         |    `4660`     | Serial number — high word |
| Discrete Input |        0         |    `true`     | Panel door closed         |
| Discrete Input |        1         |    `true`     | Safety relay OK           |
| Discrete Input |        2         |    `false`    | Network connected         |
| Discrete Input |        3         |    `false`    | E-stop pressed            |

Input registers and discrete inputs are **read-only** from a Modbus client's perspective, so their
values are static and come from `server_config.json`. Holding registers and coils are updated every
2 seconds by the simulator.

**Connecting from OIBus:** create a South Modbus connector with the following settings:

| Setting            | Value       |
| ------------------ | ----------- |
| **Host**           | `localhost` |
| **Port**           | `5020`      |
| **Slave ID**       | `1`         |
| **Address offset** | `Modbus`    |

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/modbus-item-list.csv">Download item list (CSV)</DownloadButton>
</div>

---

### MQTT Broker — `mqtt-broker` {#mqtt-broker--mqtt-broker}

| Property   | Value                                                             |
| ---------- | ----------------------------------------------------------------- |
| **Image**  | [`eclipse-mosquitto`](https://hub.docker.com/_/eclipse-mosquitto) |
| **Ports**  | `1883` (MQTT), `9001` (WebSocket)                                 |
| **Config** | `docker/mosquitto/config/`                                        |

Eclipse Mosquitto with a custom entrypoint (`docker/mosquitto/entrypoint.sh`) that injects the
`MQTT_USER` / `MQTT_PASSWORD` credentials at startup. Anonymous access is disabled.

The `9001` WebSocket port is available for browser-based MQTT clients if needed.

**Connecting from OIBus:** create a South MQTT connector with the following settings:

| Setting            | Value                        |
| ------------------ | ---------------------------- |
| **URL**            | `mqtt://localhost:1883`      |
| **QoS**            | `1`                          |
| **Authentication** | `basic`                      |
| **Username**       | `oibus`                      |
| **Password**       | `pass` (or `$MQTT_PASSWORD`) |

Items subscribe to the [scalar topics](#scalar-topics) published by the simulator (the JSON topics
are meant for file / custom-transformer testing, not point-value items):

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/mqtt-item-list.csv">Download item list (CSV)</DownloadButton>
</div>

---

### BACnet/IP Devices — `bacnet-server` {#bacnet-ip-devices--bacnet-server}

| Property  | Value                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| **Image** | `python:3.14-slim` running `docker/bacnet/bacnet_server.py` ([BACpypes3](https://github.com/JoelBender/bacpypes3)) |
| **Port**  | `47809` (host, UDP) → `47808` (container, BACnet/IP)                                                               |

A small BACnet network whose objects change over time, to test the
[BACnet south connector](../guide/south-connectors/bacnet.mdx) end to end: discovery, polling, COV
subscriptions, Explore, and [devices behind a router](../guide/south-connectors/bacnet.mdx#devices-behind-a-bacnet-router).
One process runs two devices:

```text
OIBus ── BACnet/IP, network 1 ── room device 1001 (also a router) ── virtual network 2 ── AHU device 1002, MAC 5
```

The room device is a BACnet/IP controller that also routes to a virtual network, standing in for the MS/TP
trunk of a building controller. The AHU sits on that network: it has no IP address of its own and is reached
through the room device.

| Device | Instance | Name                | Address                                                | Services                                                                                                                                                                                                        |
| ------ | -------- | ------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Room   | `1001`   | `oibus-bacnet-room` | `127.0.0.1:47809` from the host; routes to network `2` | `Who-Is`, `ReadProperty`, `ReadPropertyMultiple`, `SubscribeCOV`, plus a minimal `SubscribeCOVProperty` and `ReadRange` (missing from BACpypes3) so that items reading another property can use COV too         |
| AHU    | `1002`   | `oibus-bacnet-ahu`  | Network `2`, MAC `5`, through the room device          | `Who-Is`, `ReadProperty`, `SubscribeCOV` only, like a small MS/TP controller: rejects `ReadPropertyMultiple` and `SubscribeCOVProperty`, and its object list must be read one entry at a time (no segmentation) |

The AHU exercises the connector's routed addressing and its fallbacks: `ReadProperty` instead of
`ReadPropertyMultiple` when polling, the object list read entry by entry in **Explore**, and the warning
logged when a `SubscribeCOVProperty` is refused.

:::caution COV subscriptions to the AHU
`@bacnet-js/client` 3.3.2 sends COV subscription requests with a hop count of `0`, which routers — the room
device included — discard. Until OIBus ships the library update, poll the AHU's items.
:::

**Room device objects:**

| Object                    | Name             | Unit  | Simulation                                                                                                            | COV increment |
| ------------------------- | ---------------- | ----- | --------------------------------------------------------------------------------------------------------------------- | ------------- |
| `analog-input 1`          | `Temperature`    | `°C`  | Sine wave, 20 ± 5 °C, period ~190 s                                                                                   | `0.1`         |
| `analog-input 2`          | `Pressure`       | `hPa` | Sine wave, 1013 ± 3 hPa, period ~280 s. In fault 15 s every minute: status flags `0100`, reliability unreliable-other | `0.5`         |
| `analog-value 1`          | `Setpoint`       | `°C`  | Fixed, 21.5                                                                                                           | `0.1`         |
| `binary-input 1`          | `Door`           | —     | Square wave, period 20 s                                                                                              | —             |
| `binary-value 1`          | `Fan`            | —     | Fixed, active                                                                                                         | —             |
| `multi-state-value 1`     | `Mode`           | —     | Cycles Off / Eco / Comfort (`1` – `3`) every 15 s                                                                     | —             |
| `integer-value 1`         | `Occupancy`      | —     | People in the room, 0 – 30, changes every 30 s                                                                        | —             |
| `large-analog-value 1`    | `Energy`         | `kWh` | Meter index, +0.01 kWh per second                                                                                     | —             |
| `characterstring-value 1` | `StatusText`     | —     | `Normal`, or `Pressure sensor fault` while `Pressure` is in fault                                                     | —             |
| `trend-log 1`             | `TemperatureLog` | —     | `Temperature` logged every 10 s (real values)                                                                         | —             |
| `trend-log 2`             | `DoorLog`        | —     | `Door` logged every 10 s (enumerated values)                                                                          | —             |

Both trend logs start with 2 hours of records and hold up to 1000 records, the oldest dropped first. Their
timestamps are the container's local time, UTC: set the trend log items' **Device time zone** to `UTC`
(the item list below does).

**AHU device objects:**

| Object                | Name             | Unit | Simulation                                                        | COV increment |
| --------------------- | ---------------- | ---- | ----------------------------------------------------------------- | ------------- |
| `analog-input 1`      | `SupplyAirTemp`  | `°C` | Sine wave, 16 ± 2 °C, period ~125 s                               | `0.1`         |
| `analog-input 2`      | `ReturnAirTemp`  | `°C` | Sine wave, 22 ± 1 °C, period ~250 s                               | `0.1`         |
| `analog-output 1`     | `DamperPosition` | `%`  | Sawtooth, 0 – 99 %, period 100 s                                  | `1`           |
| `binary-output 1`     | `SupplyFan`      | —    | Square wave, period 40 s                                          | —             |
| `binary-input 1`      | `FilterAlarm`    | —    | Active 20 s every 90 s, with the in-alarm status flag (`1000`)    | —             |
| `multi-state-input 1` | `UnitState`      | —    | Cycles Off / Starting / Running / Stopping (`1` – `4`) every 10 s | —             |

:::note Port and discovery
OIBus running on the host binds the standard BACnet port `47808` itself, so the room device is published on
`47809`. Broadcasts don't go through Docker's port mapping: from the host, use the **Router (unicast)**
discovery on the room device, `127.0.0.1:47809`, which forwards the `Who-Is` to network 2: both devices are
listed. OIBus running in a container on `oibus-network` discovers both by broadcast.
:::

**Connecting from OIBus:** create a South BACnet/IP connector with the following settings:

| Setting            | Value             |
| ------------------ | ----------------- |
| **Port**           | `47808`           |
| **Discovery**      | Router (unicast)  |
| **Router address** | `127.0.0.1:47809` |

Then add items, or browse the devices with **Explore**:

| Device | Device address    | Device instance | Routed device | Network number | MAC address |
| ------ | ----------------- | --------------- | ------------- | -------------- | ----------- |
| Room   | `127.0.0.1:47809` | `1001`          | Disabled      | —              | —           |
| AHU    | `127.0.0.1:47809` | `1002`          | Enabled       | `2`            | `5`         |

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/bacnet-item-list.csv">Download item list (CSV)</DownloadButton>
</div>

| Variable                    | Default | Description                                                   |
| --------------------------- | ------- | ------------------------------------------------------------- |
| `BACNET_HOST`               | `host`  | Local IPv4 address; `host` uses the container's own interface |
| `BACNET_PORT`               | `47808` | BACnet/IP UDP port of the room device                         |
| `BACNET_TREND_LOG_INTERVAL` | `10`    | Seconds between two trend log records                         |
| `BACNET_UPDATE_INTERVAL`    | `1`     | Seconds between value updates                                 |

---

### Syslog Server — `syslog-server` _(profile: `logging`)_ {#syslog-server--syslog-server-_profile-logging_}

| Property   | Value                                                 |
| ---------- | ----------------------------------------------------- |
| **Image**  | [`python:3.14-slim`](https://hub.docker.com/_/python) |
| **Ports**  | `514` (UDP), `514` (TCP)                              |
| **Script** | `docker/syslog/syslog_server.py`                      |

A minimal syslog receiver used to test OIBus's Syslog logger (Engine settings → Logging → Syslog). It
listens on both UDP and TCP on the same port and prints every received line to stdout — no parsing or
authentication, it exists purely to let you see exactly what OIBus sends over the wire:

```bash
docker compose logs -f syslog-server
```

**Connecting from OIBus**: in Engine settings → Logging → Syslog, set **Host** `localhost`, **Port**
`514`, **Protocol** `udp4` (or `tcp`), then enable the log level you want to test.

---

### Squid Proxy — `squid-proxy` _(profile: `proxy`)_ {#squid-proxy--squid-proxy-_profile-proxy_}

| Property   | Value                                                         |
| ---------- | ------------------------------------------------------------- |
| **Image**  | [`ubuntu/squid`](https://hub.docker.com/r/ubuntu/squid)       |
| **Port**   | `3128` (HTTP/HTTPS forward proxy)                             |
| **Config** | `docker/squid/conf.d/auth.conf`, `docker/squid/entrypoint.sh` |

A real Squid forward proxy requiring HTTP Basic authentication, used to test OIBus's
[proxy server](../guide/engine/engine-settings.mdx#proxy-server) — specifically the
["Forward to upstream proxy"](../guide/engine/engine-settings.mdx#forward-to-an-upstream-proxy)
feature. `docker/squid/entrypoint.sh` generates `/etc/squid/passwords` at container startup from the
`SQUID_USER` (default `oibus`) / `SQUID_PASSWORD` (default `pass`) environment variables using
`openssl passwd -6`; `docker/squid/conf.d/auth.conf` is picked up by the default squid.conf's
`include /etc/squid/conf.d/*.conf` and requires `proxy_auth` on every request.

To test the forward-proxy feature: enable OIBus's own proxy server, then enable
**Forward to upstream proxy** with **URL** `http://localhost:3128` and the credentials above.
Requests through OIBus's proxy only succeed if it correctly attaches the upstream
`Proxy-Authorization` header — watch `docker compose logs -f squid-proxy`, or try wrong credentials,
to confirm.

---

### PostgreSQL — `postgres` {#postgresql--postgres}

| Property  | Value                                           |
| --------- | ----------------------------------------------- |
| **Image** | [`postgres`](https://hub.docker.com/_/postgres) |
| **Port**  | `5432`                                          |

A vanilla PostgreSQL instance for testing the South-PostgreSQL connector. Credentials are:

| Variable            | Default    |
| ------------------- | ---------- |
| `POSTGRES_USER`     | `oibus`    |
| `POSTGRES_PASSWORD` | `pass`     |
| `POSTGRES_DB`       | `oibus-db` |

Override passwords via the `.env` file or shell environment (e.g. `POSTGRES_PASSWORD=secret docker compose up`).

The [Simulator](#unified-simulator--simulator) writes rows into a `sensor_readings` table every
`POSTGRES_UPDATE_INTERVAL` seconds (default 10 s), created automatically on first connect:

```sql
CREATE TABLE IF NOT EXISTS sensor_readings (
    id SERIAL PRIMARY KEY,
    "timestamp" TIMESTAMPTZ NOT NULL,
    workshop TEXT NOT NULL,
    sensor_id TEXT NOT NULL,
    measurement TEXT NOT NULL,
    value DOUBLE PRECISION NOT NULL
);
```

---

### InfluxDB — `influxdb` {#influxdb--influxdb}

| Property  | Value                                             |
| --------- | ------------------------------------------------- |
| **Image** | [`influxdb:2`](https://hub.docker.com/_/influxdb) |
| **Port**  | `8088` (host) → `8086` (container)                |

An InfluxDB 2.x instance for testing the South-InfluxDB connector, initialized on first start via the
image's built-in setup mode. Credentials / connection details are:

| Variable                        | Default             |
| ------------------------------- | ------------------- |
| `DOCKER_INFLUXDB_INIT_USERNAME` | `oibus`             |
| `INFLUXDB_PASSWORD`             | `oibuspassword`     |
| `DOCKER_INFLUXDB_INIT_ORG`      | `oibus`             |
| `DOCKER_INFLUXDB_INIT_BUCKET`   | `oibus-bucket`      |
| `INFLUXDB_TOKEN`                | `oibus-admin-token` |

:::note Why not `pass`?
Every other service in this stack defaults to the `oibus` / `pass` credentials, but InfluxDB 2
rejects passwords shorter than 8 characters during setup, so `pass` cannot be used here. Override it
with your own value (8+ characters) via `INFLUXDB_PASSWORD` if needed.
:::

The [Simulator](#unified-simulator--simulator) writes points to this bucket every
`INFLUXDB_UPDATE_INTERVAL` seconds (default 10 s). Data is not persisted across container recreation
(no volume is mounted), matching the `postgres` service's ephemeral setup.

The container listens on `8086` internally, mapped to host port `8088` to avoid clashing with a
locally-installed InfluxDB. Other containers on `oibus-network` (like the simulator) reach it at
`http://influxdb:8086`; from the host (e.g. OIBus running via `npm start`, or the InfluxDB UI in a
browser) use `http://localhost:8088`.

Override the password/token via the `.env` file or shell environment (e.g.
`INFLUXDB_PASSWORD=secret docker compose up`).

**Example item query (`version: 2`, Flux):** OIBus substitutes `@StartTime` / `@EndTime` directly
(unquoted) into the item's `query` setting, so they can be used as Flux time literals in `range()`.
This queries the `temperature` measurement written by the simulator, filtered down to one sensor via
its tags:

```flux title="South-InfluxDB item query"
from(bucket: "oibus-bucket")
  |> range(start: @StartTime, stop: @EndTime)
  |> filter(fn: (r) => r._measurement == "temperature")
  |> filter(fn: (r) => r._field == "value")
  |> filter(fn: (r) => r.workshop == "workshop1" and r.sensor_id == "sensor1")
  |> keep(columns: ["_time", "_value", "workshop", "sensor_id"])
```

Drop the last two `filter()` calls (or adjust the tag values) to pull every workshop/sensor for a
measurement, or swap `"temperature"` for any of the other measurements the simulator writes
(`humidity`, `pressure`, `vibration`, `co2` — see the [sensor table below](#influxdb-thread)).

:::tip Excluding the start of the range
Flux's `range()` is inclusive of `start` (`start <= _time < stop`). Since OIBus's next poll starts
exactly where the previous one's `@EndTime` left off, a point landing exactly on that boundary would
be returned twice. Add an explicit filter on `_time` to make the start exclusive too:

```flux
from(bucket: "oibus-bucket")
  |> range(start: @StartTime, stop: @EndTime)
  |> filter(fn: (r) => r._time > @StartTime)
  |> filter(fn: (r) => r._measurement == "temperature")
  |> filter(fn: (r) => r._field == "value")
```

:::

---

### FTP Server — `ftp-server` _(profile: `ftp`)_ {#ftp-server--ftp-server-_profile-ftp_}

| Property  | Value                                                     |
| --------- | --------------------------------------------------------- |
| **Image** | [`fauria/vsftpd`](https://hub.docker.com/r/fauria/vsftpd) |
| **Ports** | `20`, `21`, `21100–21110` (passive)                       |

Passive-mode vsftpd. Credentials: `oibus` / `pass` (override the password via `FTP_PASSWORD`). The
`oibus` user's home directory is mounted at `docker/ftp/data/oibus/`.

When the [Simulator](#unified-simulator--simulator) is running, it uploads a
[rolling CSV file](#ftp--sftp-threads) to the root of the home directory (`/`) every minute. To collect
these files, point an OIBus FTP south at `localhost:21` and use the remote folder `/`.

---

### SFTP Server — `sftp-server` _(profile: `ftp`)_ {#sftp-server--sftp-server-_profile-ftp_}

| Property  | Value                                               |
| --------- | --------------------------------------------------- |
| **Image** | [`atmoz/sftp`](https://hub.docker.com/r/atmoz/sftp) |
| **Port**  | `2222` (SSH)                                        |

Single-user SFTP server. Credentials: `oibus` / `pass` (override the password via `SFTP_PASSWORD`).
The server's `/upload` directory is mounted at `docker/sftp/data/`.

When the [Simulator](#unified-simulator--simulator) is running, it uploads a
[rolling CSV file](#ftp--sftp-threads) to `/upload` every minute. To collect these files, point an
OIBus SFTP south at `localhost:2222` and use the remote folder `/upload`.

---

### OIBus Runtime — `oibus` _(profile: `oibus`)_ {#oibus-runtime--oibus-_profile-oibus_}

| Property  | Value                                                                                        |
| --------- | -------------------------------------------------------------------------------------------- |
| **Image** | [`ghcr.io/optimistiksas/oibus`](https://github.com/OptimistikSAS/OIBus/pkgs/container/oibus) |
| **Port**  | `2223` (web UI / API)                                                                        |
| **Data**  | `./data-folder` → `/app/OIBus/OIBusData`                                                     |

The OIBus runtime itself, useful when you want to test the full stack inside Docker rather than running
the backend with `npm start`. See [Docker Image](./docker.mdx) for details about this image.

---

### Nginx — `nginx` _(profile: `oibus`)_ {#nginx--nginx-_profile-oibus_}

| Property   | Value                                     |
| ---------- | ----------------------------------------- |
| **Image**  | [`nginx`](https://hub.docker.com/_/nginx) |
| **Ports**  | `80` (HTTP), `443` (HTTPS)                |
| **Config** | `docker/nginx/`                           |

Reverse proxy in front of the OIBus container. Requires the `DOMAIN` environment variable and TLS
certificates in `docker/nginx/certs/`. Only needed when testing the full TLS / reverse-proxy setup.

---

### Unified Simulator — `simulator` {#unified-simulator--simulator}

| Property      | Value                                                                            |
| ------------- | -------------------------------------------------------------------------------- |
| **Image**     | [`python:3.14-slim`](https://hub.docker.com/_/python)                            |
| **Script**    | `docker/simulator/simulator.py`                                                  |
| **Libraries** | `pymodbus==3.6.9`, `paho-mqtt`, `influxdb-client`, `psycopg2-binary`, `paramiko` |

A single Python script that drives the Modbus server, the MQTT broker, InfluxDB, PostgreSQL and the
FTP/SFTP servers. It runs one daemon thread per target. Each thread has its own retry loop, so a failure
in one target, or a target whose profile isn't running, doesn't affect the others.

#### Modbus thread {#modbus-thread}

Writes to the Modbus server every `MODBUS_UPDATE_INTERVAL` seconds (default 2 s). All values are
sinusoidal with 5 % random noise unless stated otherwise.

**Holding registers — uint16 (1 word):**

| Protocol addr | Name        | Base | Amplitude | Period |
| :-----------: | ----------- | ---: | --------: | -----: |
|       0       | temperature |  250 |        50 |   60 s |
|       1       | humidity    |  600 |       200 |  120 s |
|       2       | pressure    |  100 |        30 |  180 s |
|       3       | vibration   |  250 |       200 |   30 s |
|       4       | co2         |  600 |       200 |  300 s |
|       5       | flow_rate   |  150 |        80 |   90 s |

**Holding registers — extended data types (multi-word):**

| Protocol addr | Name             | Data type |    Base | Amplitude | Period |
| :-----------: | ---------------- | --------- | ------: | --------: | -----: |
|       6       | outdoor_temp     | int16     |       5 |        25 |  240 s |
|     7 – 8     | production_count | uint32    |  50 000 |    40 000 |  600 s |
|    9 – 10     | power_kw         | float     |    75.5 |      45.0 |  180 s |
|    11 – 12    | energy_balance   | int32     |       0 |     5 000 |  360 s |
|    13 – 16    | shaft_speed      | double    | 1 500.0 |     300.0 |  120 s |
|      17       | status_flags     | bitfield  |       — |         — |      — |

`status_flags` is a 16-bit register whose individual bits are independent square waves:

| Bit | Name            | Period |
| :-: | --------------- | -----: |
|  0  | motor_running   |   60 s |
|  1  | fault_detected  |  300 s |
|  2  | maintenance_due |  600 s |
|  3  | overload        |  120 s |

**Coils (square wave, 1 = on for first half of period):**

| Protocol addr | Name         | Period |
| :-----------: | ------------ | -----: |
|       0       | pump_running |   30 s |
|       1       | valve_open   |   45 s |
|       2       | alarm_active |  120 s |
|       3       | machine_on   |   20 s |

:::info Multi-word encoding
OIBus applies an unconditional `swap32() + swap16()` on multi-word values before reading them. The
simulator accounts for this by writing the **low 16-bit word before the high 16-bit word** within each
32-bit dword. This matches the default OIBus settings (`swapWordsInDWords: false`,
`endianness: big-endian`).
:::

#### MQTT thread {#mqtt-thread}

Publishes to the MQTT broker every `MQTT_UPDATE_INTERVAL` seconds (default 2 s). Each publish cycle
sends **two families** of topics:

- **Scalar topics** — a single number, for value-based items.
- **JSON topics** (under `<workshop>/json/<shape>`) — structured payloads of different shapes. OIBus's
  MQTT south ingests these as a JSON file held in memory, which makes them ideal for exercising custom transformers.

##### Scalar topics {#scalar-topics}

Topics follow the pattern `<workshop>/<sensor>/<type>` and carry a bare number (e.g. `23.5`). All
values are sinusoidal with 5 % random noise.

| Topic                           |    Base | Amplitude | Period |
| ------------------------------- | ------: | --------: | -----: |
| `workshop1/sensor1/temperature` |    30.0 |      10.0 |   60 s |
| `workshop1/sensor2/humidity`    |    55.0 |      25.0 |  120 s |
| `workshop1/sensor3/pressure`    | 1 000.0 |      50.0 |  180 s |
| `workshop1/sensor4/vibration`   |     5.0 |       5.0 |   30 s |
| `workshop2/sensor1/temperature` |    28.0 |       8.0 |   90 s |
| `workshop2/sensor2/humidity`    |    50.0 |      20.0 |  150 s |
| `workshop2/sensor3/pressure`    |   990.0 |      40.0 |  210 s |
| `workshop2/sensor4/vibration`   |     4.0 |       4.0 |   45 s |

##### JSON topics {#json-topics}

Each topic publishes a different JSON **shape**, so connectors and custom transformers can be tested
against the full range of payloads OIBus may receive over MQTT. Numeric values vary every cycle
(sinusoidal with noise).

| Topic                   | Shape                                   |
| ----------------------- | --------------------------------------- |
| `workshop1/json/flat`   | Flat object (single reading)            |
| `workshop1/json/nested` | Nested objects                          |
| `workshop1/json/array`  | Array of readings (a batch)             |
| `workshop2/json/mixed`  | Every JSON scalar type + array + object |
| `workshop2/json/string` | A JSON string                           |
| `workshop2/json/number` | A bare JSON number                      |

Example payloads:

```json title="workshop1/json/flat"
{ "value": 35.17, "unit": "celsius", "timestamp": "2026-06-04T08:15:06.673+00:00", "quality": "good" }
```

```json title="workshop1/json/nested"
{
  "sensor": { "id": "sensor-42", "type": "temperature", "location": { "workshop": "workshop1", "line": 3 } },
  "reading": { "value": 34.9, "timestamp": "2026-06-04T08:15:06.673+00:00" }
}
```

```json title="workshop1/json/array"
[
  { "timestamp": "2026-06-04T08:15:06.673+00:00", "value": 34.95 },
  { "timestamp": "2026-06-04T08:15:08.673+00:00", "value": 35.48 },
  { "timestamp": "2026-06-04T08:15:10.673+00:00", "value": 37.16 }
]
```

```json title="workshop2/json/mixed"
{
  "int": 116,
  "float": 3.741,
  "bool": true,
  "string": "ok",
  "null": null,
  "tags": ["alpha", "beta"],
  "nested": { "a": 1, "b": [1, 2, 3] }
}
```

```json title="workshop2/json/string"
"reading-12"
```

```json title="workshop2/json/number"
42.7
```

:::tip Testing custom transformers
The `nested`, `array` and `mixed` payloads contain fields that are themselves objects or arrays. They
are useful to test a custom transformer that derives the output filename or content from a payload
field — returning a non-string value there must never reach the metrics database, and these topics
make that edge case easy to reproduce.
:::

#### InfluxDB thread {#influxdb-thread}

Writes to InfluxDB every `INFLUXDB_UPDATE_INTERVAL` seconds (default **10 s**). Each write cycle
writes one point per sensor, each tagged with `workshop` and `sensor_id` and carrying a single `value`
field, spread across several measurements so OIBus's InfluxDB south connector has multiple
measurements/tags to query against:

| Measurement | Workshop  | Sensor id |   Base | Amplitude | Period |
| ----------- | --------- | --------- | -----: | --------: | -----: |
| temperature | workshop1 | sensor1   |   22.0 |       5.0 |   60 s |
| humidity    | workshop1 | sensor2   |   45.0 |      15.0 |   90 s |
| pressure    | workshop1 | sensor3   | 1010.0 |      20.0 |  120 s |
| temperature | workshop2 | sensor1   |   20.0 |       4.0 |   75 s |
| vibration   | workshop2 | sensor2   |    3.0 |       2.0 |   40 s |
| co2         | workshop2 | sensor3   |  500.0 |     150.0 |  200 s |

#### PostgreSQL thread {#postgresql-thread}

Writes to PostgreSQL every `POSTGRES_UPDATE_INTERVAL` seconds (default **10 s**), inserting one row per
sensor into the `sensor_readings` table (see [PostgreSQL](#postgresql--postgres) above). It uses the
exact same sensor list as the InfluxDB thread, with `workshop`/`sensor_id`/`measurement` columns
standing in for InfluxDB's tags — so both databases end up with the same data, shaped for their
respective query models (Flux/InfluxQL tags vs a SQL `WHERE` clause).

#### FTP / SFTP threads {#ftp--sftp-threads}

Two threads, one for the [FTP server](#ftp-server--ftp-server-profile-ftp) and one for the
[SFTP server](#sftp-server--sftp-server-profile-ftp), each upload a new CSV file every
`FILE_UPDATE_INTERVAL` seconds (default **60 s**). They keep retrying until their server is reachable,
so files are only generated while the `ftp` profile is up.

- **File name:** `sensors-<UTC timestamp>Z.csv`, for example `sensors-20260923T103401Z.csv`. Names sort
  chronologically.
- **Destination:** `/` on the FTP server (`docker/ftp/data/oibus/` on the host), and `/upload` on the
  SFTP server (`docker/sftp/data/` on the host).
- **Content:** a header row followed by 5 to 30 random rows. Each row is a reading from one of the
  [sensors used by the InfluxDB thread](#influxdb-thread). Timestamps are spread over the elapsed
  interval and sorted:

```csv title="sensors-20260923T103408Z.csv"
timestamp,workshop,sensor_id,measurement,value
2026-09-23T10:34:06.364+00:00,workshop1,sensor1,temperature,23.76
2026-09-23T10:34:06.618+00:00,workshop2,sensor3,co2,519.6
2026-09-23T10:34:06.945+00:00,workshop2,sensor3,co2,517.47
2026-09-23T10:34:07.099+00:00,workshop2,sensor1,temperature,21.59
```

- **Atomic upload:** each file is uploaded as `<name>.tmp` and then renamed. A south connector filtering
  on `.*\.csv` never picks up a partially written file.
- **Rolling window:** after each upload, only the `FILE_MAX_COUNT` most recent `sensors-*.csv` files
  (default **10**) are kept on each server, and older ones are deleted. Files that OIBus has already
  retrieved and deleted no longer count toward the limit.

:::tip Faster iterations
To test a south connector without waiting a minute between files, lower the interval for a single run:
`docker compose --profile simulator run --rm -e FILE_UPDATE_INTERVAL=5 simulator`.
:::

#### Environment variables {#environment-variables}

| Variable                   | Default                | Description                                             |
| -------------------------- | ---------------------- | ------------------------------------------------------- |
| `RETRY_INTERVAL`           | `10`                   | Seconds between reconnection attempts                   |
| `MODBUS_HOST`              | `modbus-server`        | Hostname of the Modbus server                           |
| `MODBUS_PORT`              | `5020`                 | Modbus TCP port                                         |
| `MODBUS_SLAVE_ID`          | `1`                    | Modbus slave / unit ID                                  |
| `MODBUS_UPDATE_INTERVAL`   | `2`                    | Seconds between Modbus write cycles                     |
| `MQTT_BROKER`              | `mqtt-broker`          | Hostname of the MQTT broker                             |
| `MQTT_PORT`                | `1883`                 | MQTT port                                               |
| `MQTT_USER`                | `oibus`                | MQTT username                                           |
| `MQTT_PASSWORD`            | `pass`                 | MQTT password (also set via `$MQTT_PASSWORD`)           |
| `MQTT_UPDATE_INTERVAL`     | `2`                    | Seconds between MQTT publish cycles                     |
| `INFLUXDB_URL`             | `http://influxdb:8086` | InfluxDB base URL                                       |
| `INFLUXDB_TOKEN`           | `oibus-admin-token`    | InfluxDB API token (also set via `$INFLUXDB_TOKEN`)     |
| `INFLUXDB_ORG`             | `oibus`                | InfluxDB organisation                                   |
| `INFLUXDB_BUCKET`          | `oibus-bucket`         | InfluxDB bucket                                         |
| `INFLUXDB_UPDATE_INTERVAL` | `10`                   | Seconds between InfluxDB write cycles                   |
| `POSTGRES_HOST`            | `postgres`             | Hostname of the PostgreSQL server                       |
| `POSTGRES_PORT`            | `5432`                 | PostgreSQL port                                         |
| `POSTGRES_USER`            | `oibus`                | PostgreSQL username                                     |
| `POSTGRES_PASSWORD`        | `pass`                 | PostgreSQL password (also set via `$POSTGRES_PASSWORD`) |
| `POSTGRES_DB`              | `oibus-db`             | PostgreSQL database name                                |
| `POSTGRES_UPDATE_INTERVAL` | `10`                   | Seconds between PostgreSQL write cycles                 |
| `FTP_HOST`                 | `ftp-server`           | Hostname of the FTP server                              |
| `FTP_PORT`                 | `21`                   | FTP port                                                |
| `FTP_USER`                 | `oibus`                | FTP username                                            |
| `FTP_PASSWORD`             | `pass`                 | FTP password (also set via `$FTP_PASSWORD`)             |
| `FTP_REMOTE_DIR`           | `/`                    | FTP directory where CSV files are uploaded              |
| `SFTP_HOST`                | `sftp-server`          | Hostname of the SFTP server                             |
| `SFTP_PORT`                | `22`                   | SFTP port (inside the Docker network)                   |
| `SFTP_USER`                | `oibus`                | SFTP username                                           |
| `SFTP_PASSWORD`            | `pass`                 | SFTP password (also set via `$SFTP_PASSWORD`)           |
| `SFTP_REMOTE_DIR`          | `/upload`              | SFTP directory where CSV files are uploaded             |
| `FILE_UPDATE_INTERVAL`     | `60`                   | Seconds between two generated FTP/SFTP files            |
| `FILE_MAX_COUNT`           | `10`                   | Generated files kept on each server (oldest deleted)    |

---

## Passwords and Secrets {#passwords-and-secrets}

Every service uses the same default credentials, `oibus` / `pass`, so there's a single pair to
remember when connecting OIBus to any of them. The one exception is InfluxDB, whose password must be
at least 8 characters (see [its note above](#influxdb--influxdb)). Sensitive values are read from
environment variables — create a `.env` file at the repository root to override them locally without
touching `docker-compose.yml`:

```dotenv title=".env"
MQTT_PASSWORD=my_mqtt_secret
POSTGRES_PASSWORD=my_pg_secret
INFLUXDB_PASSWORD=my_influx_secret
INFLUXDB_TOKEN=my_influx_token
FTP_PASSWORD=my_ftp_secret
SFTP_PASSWORD=my_sftp_secret
OPCUA_DEFAULT_PASSWORD=my_opcua_secret
OPCUA_ADMIN_PASSWORD=my_admin_secret
SQUID_PASSWORD=my_squid_secret
DOMAIN=oibus.example.com
```

`.env` is listed in `.gitignore` — it will never be committed.

---

## Integration tests {#integration-tests}

The integration tests check a whole OIBus against real servers: they create connectors through the public
API, make the data of the servers change, and compare what OIBus sends with what was written. They cover the
OPC UA, Modbus, MQTT, PostgreSQL and SFTP South connectors, and the MQTT and File Writer North connectors.

One of them, `upgrade`, checks the upgrade from the previous version: it configures a published 3.9 release, stops it with
contents waiting in the caches of its North connectors, starts the tested OIBus on the same data folder, and checks that the
configuration, the secrets and the certificates are kept, that the collection goes on where it stopped, and that the
contents are delivered. The release is downloaded from GitHub on the first run and kept in `backend/integration/.cache`.
Its version and the digests of its archives are in `backend/integration/harness/previous-release.ts`.

They have their own servers, separate from the stack above: `backend/integration/docker-compose.yml`, with
pinned versions and other ports, so both can run at the same time. With Docker running, from the `backend/`
directory:

```bash
# Compile the backend and test it
pnpm run test:integration

# Only some of the test files
pnpm run test:integration mqtt opcua
pnpm run test:integration upgrade

# Test a packaged binary instead, as before a release
pnpm run test:integration --binary ../build/bin/macos-arm64/binaries/oibus

# Leave the servers running, to run the tests again faster
pnpm run test:integration --keep
```

The logs and the files OIBus wrote stay in `backend/integration/.run` until the next run. In GitHub Actions,
the tests run [before a release is published](./release.mdx#integration), or by hand on a branch.

## Useful Commands {#useful-commands}

```bash
# Start the recommended development stack (IoT servers + simulator + database)
npm run docker:dev

# Development stack + FTP/SFTP servers with rolling CSV files
docker compose --profile iot --profile database --profile ftp --profile simulator up -d

# Tail simulator logs (Modbus, MQTT, InfluxDB, PostgreSQL and FTP/SFTP writes)
docker compose logs -f simulator

# Restart the simulator after changing docker/simulator/simulator.py
docker compose --profile simulator up -d --force-recreate simulator

# Restart the Modbus server after changing docker/modbus/server_config.json
docker compose --profile iot up -d --force-recreate modbus-server

# Restart the BACnet devices after changing docker/bacnet/bacnet_server.py
docker compose --profile iot up -d --force-recreate bacnet-server

# Stop everything and remove containers (data volumes are kept)
npm run docker:down
```
