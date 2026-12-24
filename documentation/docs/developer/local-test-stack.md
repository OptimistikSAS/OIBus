---
title: Local test stack
sidebar_label: Local test stack
description: Start simulated OPC UA, Modbus, MQTT, S7, BACnet, database and file servers with Docker, to develop and test OIBus connectors.
keywords: [Docker Compose, simulator, test servers, OPC UA, Modbus, MQTT, integration tests]
displayed_sidebar: developerSidebar
---

import DownloadButton from '@site/src/components/DownloadButton';

# Local test stack

The repository contains a Docker Compose file that starts simulated industrial servers, databases and file servers. Use it to develop and test the connectors of OIBus without real equipment.

You only need Docker, with Docker Compose.

## Quick start {#quick-start}

Run these commands from `backend/`:

| Command                    | What it starts                                             |
| -------------------------- | ---------------------------------------------------------- |
| `pnpm run docker:dev`      | Protocol servers, databases and simulator. **Recommended** |
| `pnpm run docker:iot`      | Protocol servers only: OPC UA, Modbus, MQTT, BACnet, S7    |
| `pnpm run docker:database` | Databases only: PostgreSQL, InfluxDB, MongoDB              |
| `pnpm run docker:ftp`      | FTP and SFTP servers                                       |
| `pnpm run docker:logging`  | Syslog receiver                                            |
| `pnpm run docker:proxy`    | Proxy with authentication                                  |
| `pnpm run docker:all`      | Everything, with OIBus and nginx in Docker                 |
| `pnpm run docker:down`     | Stops and removes all the containers                       |

`pnpm run docker:simulator` starts the same services as `docker:dev`.

Each service belongs to a **profile** of Docker Compose. A plain `docker compose up` starts nothing: choose the profiles, for example to add the file servers to the recommended stack:

```bash
docker compose --profile iot --profile database --profile simulator --profile ftp up -d
```

| Profile     | Services                                                                     |
| ----------- | ---------------------------------------------------------------------------- |
| `iot`       | `opcua-server`, `modbus-server`, `mqtt-broker`, `bacnet-server`, `s7-server` |
| `database`  | `postgres`, `influxdb`, `mongo`                                              |
| `simulator` | `simulator`, which writes data to the servers of the other profiles          |
| `ftp`       | `ftp-server`, `sftp-server`                                                  |
| `logging`   | `syslog-server`                                                              |
| `proxy`     | `squid-proxy`                                                                |
| `oibus`     | `oibus`, `nginx`                                                             |

An OIBus started on your machine reaches the services on `localhost`. A container reaches them by their name, on the network `oibus-network`.

## Credentials {#passwords-and-secrets}

Every service uses the login `oibus` and the password `pass`, except InfluxDB, whose password is `oibuspassword` because it requires at least 8 characters.

To change them, create a file `.env` at the root of the repository. Git ignores it.

```dotenv title=".env"
MQTT_PASSWORD=my_mqtt_secret
POSTGRES_PASSWORD=my_pg_secret
INFLUXDB_PASSWORD=my_influx_secret
INFLUXDB_TOKEN=my_influx_token
MONGO_PASSWORD=my_mongo_secret
FTP_PASSWORD=my_ftp_secret
SFTP_PASSWORD=my_sftp_secret
OPCUA_DEFAULT_PASSWORD=my_opcua_secret
OPCUA_ADMIN_PASSWORD=my_admin_secret
SQUID_PASSWORD=my_squid_secret
DOMAIN=oibus.example.com
```

## Services {#services}

### OPC UA server (`opcua-server`) {#opc-ua-server--opcua-server}

| Property      | Value                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ |
| Port          | `50000`                                                                                    |
| Script        | `docker/opcua/opcua_server.py`, with [asyncua](https://github.com/FreeOpcUa/opcua-asyncio) |
| Configuration | `docker/opcua/nodes_config.json`                                                           |
| History       | In the Docker volume `opcua-history`                                                       |

To connect the [OPC UA South connector](../guide/south-connectors/opcua.mdx):

| Setting             | Value                                      |
| ------------------- | ------------------------------------------ |
| **URL**             | `opc.tcp://localhost:50000`                |
| **Security mode**   | **None**, **Sign** or **Sign and encrypt** |
| **Security policy** | **None**, or **Basic256-SHA256**           |
| **Authentication**  | **Username/Password**                      |
| **Username**        | `oibus`                                    |
| **Password**        | `pass`                                     |

The server refuses anonymous connections. A second user, `admin`, has the password `pass` too (`OPCUA_ADMIN_PASSWORD`).

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/opcua-item-list.csv">Download the item list (CSV)</DownloadButton>
</div>

The nodes are in the folder `OIBus` of the server, in the namespace 3: the node ID of `Temperature` is `ns=3;i=1023`.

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

To add a node, add it to `nodes_config.json` and create the container again. `EngineeringUnits` (a [UNECE code](https://reference.opcfoundation.org/Core/Part8/v105/docs/5.6.3), a display name and a description) and `EURange` are optional.

The server keeps the history of every node, so you can test a [history query](../guide/data-flow/history-queries.md). Two limits apply, whichever comes first:

| Variable                        | Default  | Effect                                              |
| ------------------------------- | -------- | --------------------------------------------------- |
| `OPCUA_HISTORY_MAX_VALUES`      | `100000` | Max values kept per node — the oldest are dropped   |
| `OPCUA_HISTORY_RETENTION_HOURS` | `168`    | Values older than this are dropped too (`0`: never) |

To start again with an empty history, stop the container and run `docker volume rm oibus_opcua-history`.

### Modbus server (`modbus-server`) {#modbus-server--modbus-server}

| Property      | Value                                                               |
| ------------- | ------------------------------------------------------------------- |
| Port          | `5020`                                                              |
| Image         | [`oitc/modbus-server`](https://hub.docker.com/r/oitc/modbus-server) |
| Configuration | `docker/modbus/server_config.json`                                  |

To connect the [Modbus South connector](../guide/south-connectors/modbus.mdx):

| Setting            | Value       |
| ------------------ | ----------- |
| **Host**           | `localhost` |
| **Port**           | `5020`      |
| **Slave ID**       | `1`         |
| **Address offset** | **Modbus**  |

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/modbus-item-list.csv">Download the item list (CSV)</DownloadButton>
</div>

The [simulator](#modbus-thread) updates the holding registers and the coils every 2 seconds. The input registers and the discrete inputs are read-only, with fixed values:

| Register type  | Protocol address | Initial value | Description               |
| -------------- | :--------------: | :-----------: | ------------------------- |
| Input Register |        0         |     `314`     | Firmware version (uint16) |
| Input Register |        1         |    `22136`    | Serial number — low word  |
| Input Register |        2         |    `4660`     | Serial number — high word |
| Discrete Input |        0         |    `true`     | Panel door closed         |
| Discrete Input |        1         |    `true`     | Safety relay OK           |
| Discrete Input |        2         |    `false`    | Network connected         |
| Discrete Input |        3         |    `false`    | E-stop pressed            |

:::note
The keys of `server_config.json` start at 1, while Modbus addresses start at 0 on the network: the key is the address plus one. This does not change the settings of OIBus, which keep the **Modbus** offset.
:::

### MQTT broker (`mqtt-broker`) {#mqtt-broker--mqtt-broker}

| Property      | Value                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| Ports         | `1883` (MQTT), `9001` (WebSocket)                                                                       |
| Image         | [`eclipse-mosquitto`](https://hub.docker.com/_/eclipse-mosquitto)                                       |
| Configuration | `docker/mosquitto/config/`. The script `docker/mosquitto/entrypoint.sh` creates the user at each start. |

To connect the [MQTT South connector](../guide/south-connectors/mqtt.mdx):

| Setting            | Value                   |
| ------------------ | ----------------------- |
| **URL**            | `mqtt://localhost:1883` |
| **QoS**            | **1**                   |
| **Authentication** | **Username/Password**   |
| **Username**       | `oibus`                 |
| **Password**       | `pass`                  |

The broker refuses anonymous connections. The items of this list subscribe to the [scalar topics](#scalar-topics) of the simulator:

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/mqtt-item-list.csv">Download the item list (CSV)</DownloadButton>
</div>

### BACnet devices (`bacnet-server`) {#bacnet-ip-devices--bacnet-server}

| Property | Value                                                                                       |
| -------- | ------------------------------------------------------------------------------------------- |
| Port     | `47809` (UDP) on your machine, `47808` in the container                                     |
| Script   | `docker/bacnet/bacnet_server.py`, with [BACpypes3](https://github.com/JoelBender/bacpypes3) |

This service simulates two devices, to test the [BACnet South connector](../guide/south-connectors/bacnet.mdx): discovery, polling, change of value (COV) subscriptions, **Explore**, and [devices behind a router](../guide/south-connectors/bacnet.mdx#devices-behind-a-bacnet-router).

```text
OIBus ── BACnet/IP, network 1 ── room device 1001 (also a router) ── virtual network 2 ── AHU device 1002, MAC 5
```

| Device | Instance | Name                | Address                                  | What it tests                                                                                                                                    |
| ------ | -------- | ------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Room   | `1001`   | `oibus-bacnet-room` | `127.0.0.1:47809`, routes to network `2` | A complete controller: `Who-Is`, `ReadProperty`, `ReadPropertyMultiple`, `SubscribeCOV`, `SubscribeCOVProperty`, `ReadRange`                     |
| AHU    | `1002`   | `oibus-bacnet-ahu`  | Network `2`, MAC `5`, through the room   | A small MS/TP controller: only `Who-Is`, `ReadProperty` and `SubscribeCOV`. It has no segmentation: its object list is read one entry at a time. |

To connect the connector:

| Setting            | Value                |
| ------------------ | -------------------- |
| **Port**           | `47808`              |
| **Discovery**      | **Router (unicast)** |
| **Router address** | `127.0.0.1:47809`    |

Use this discovery from your machine, because broadcasts do not cross the port mapping of Docker. An OIBus in a container on `oibus-network` can also use **Broadcast Who-Is**. The simulated device is on the port `47809` because OIBus itself uses the standard port `47808`.

Then add items, or browse the devices with **Explore**:

| Device | Device address    | Device instance | Routed device | Network number | MAC address |
| ------ | ----------------- | --------------- | ------------- | -------------- | ----------- |
| Room   | `127.0.0.1:47809` | `1001`          | Disabled      | —              | —           |
| AHU    | `127.0.0.1:47809` | `1002`          | Enabled       | `2`            | `5`         |

<div style={{ display: 'flex', justifyContent: 'center' }}>
  <DownloadButton link="/files/bacnet-item-list.csv">Download the item list (CSV)</DownloadButton>
</div>

:::caution[Subscriptions to the AHU]
The library `@bacnet-js/client` 3.3.2, which OIBus uses, cannot subscribe to the changes of a device behind a router. Poll the items of the AHU instead.
:::

Objects of the room device:

| Object                    | Name             | Unit  | Simulation                                                                               | COV increment |
| ------------------------- | ---------------- | ----- | ---------------------------------------------------------------------------------------- | ------------- |
| `analog-input 1`          | `Temperature`    | `°C`  | Sine wave, 20 ± 5 °C, period ~190 s                                                      | `0.1`         |
| `analog-input 2`          | `Pressure`       | `hPa` | Sine wave, 1013 ± 3 hPa, period ~280 s. In fault 15 s every minute (status flags `0100`) | `0.5`         |
| `analog-value 1`          | `Setpoint`       | `°C`  | Fixed, 21.5                                                                              | `0.1`         |
| `binary-input 1`          | `Door`           | —     | Square wave, period 20 s                                                                 | —             |
| `binary-value 1`          | `Fan`            | —     | Fixed, active                                                                            | —             |
| `multi-state-value 1`     | `Mode`           | —     | Cycles Off / Eco / Comfort (`1` – `3`) every 15 s                                        | —             |
| `integer-value 1`         | `Occupancy`      | —     | People in the room, 0 – 30, changes every 30 s                                           | —             |
| `large-analog-value 1`    | `Energy`         | `kWh` | Meter index, +0.01 kWh per second                                                        | —             |
| `characterstring-value 1` | `StatusText`     | —     | `Normal`, or `Pressure sensor fault` while `Pressure` is in fault                        | —             |
| `trend-log 1`             | `TemperatureLog` | —     | `Temperature` logged every 10 s (real values)                                            | —             |
| `trend-log 2`             | `DoorLog`        | —     | `Door` logged every 10 s (enumerated values)                                             | —             |

Both trend logs start with 2 hours of records and keep the last 1000. Their timestamps are in UTC: set the **Device time zone** of the items to `UTC`, as in the item list above.

Objects of the AHU:

| Object                | Name             | Unit | Simulation                                                        | COV increment |
| --------------------- | ---------------- | ---- | ----------------------------------------------------------------- | ------------- |
| `analog-input 1`      | `SupplyAirTemp`  | `°C` | Sine wave, 16 ± 2 °C, period ~125 s                               | `0.1`         |
| `analog-input 2`      | `ReturnAirTemp`  | `°C` | Sine wave, 22 ± 1 °C, period ~250 s                               | `0.1`         |
| `analog-output 1`     | `DamperPosition` | `%`  | Sawtooth, 0 – 99 %, period 100 s                                  | `1`           |
| `binary-output 1`     | `SupplyFan`      | —    | Square wave, period 40 s                                          | —             |
| `binary-input 1`      | `FilterAlarm`    | —    | Active 20 s every 90 s, with the in-alarm status flag (`1000`)    | —             |
| `multi-state-input 1` | `UnitState`      | —    | Cycles Off / Starting / Running / Stopping (`1` – `4`) every 10 s | —             |

The script reads these environment variables:

| Variable                    | Default | Description                                                   |
| --------------------------- | ------- | ------------------------------------------------------------- |
| `BACNET_HOST`               | `host`  | Local IPv4 address; `host` uses the container's own interface |
| `BACNET_PORT`               | `47808` | BACnet/IP UDP port of the room device                         |
| `BACNET_TREND_LOG_INTERVAL` | `10`    | Seconds between two trend log records                         |
| `BACNET_UPDATE_INTERVAL`    | `1`     | Seconds between value updates                                 |

### S7 PLC (`s7-server`) {#s7-plc--s7-server}

| Property | Value                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Port     | `102`                                                                                     |
| Script   | `docker/s7/s7_server.py`, with [python-snap7](https://github.com/gijzelaerr/python-snap7) |

To connect the [S7 South connector](../guide/south-connectors/s7.mdx), set **Host** to `localhost`, **Port** to `102` and **Rack** to `0`. Any **Slot** works.

| Area     | Content                                                                                      |
| -------- | -------------------------------------------------------------------------------------------- |
| DB1      | Fixed values of every data type, then 250 `REAL` values from the byte 200                    |
| DB2      | Values updated every second: a `DINT` counter at 0, a `REAL` sine wave at 4, a `BOOL` at 8.0 |
| Merkers  | `MB0` = `0x5A`, `M32.2` = `true`, `MR4` = `1.25`, `MW8` = `4242`                             |
| Inputs   | `IB0` = `0x0F`, `IW2` = `1000`                                                               |
| Outputs  | `QB0` = `0xF0`                                                                               |
| Timers   | `T0` to `T7`. The simulated PLC answers with the value of `T0` for each of them.             |
| Counters | `C0` to `C7`, with the same limit                                                            |

### PostgreSQL (`postgres`) {#postgresql--postgres}

| Property | Value                                           |
| -------- | ----------------------------------------------- |
| Port     | `5432`                                          |
| Image    | [`postgres`](https://hub.docker.com/_/postgres) |
| Database | `oibus-db`                                      |

Use it to test the PostgreSQL [South](../guide/south-connectors/postgresql.mdx) and [North](../guide/north-connectors/postgresql.md) connectors. Every 10 seconds, the [simulator](#postgresql-thread) adds rows to the table `sensor_readings`, which it creates at its first connection:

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

The data does not survive the removal of the container.

### InfluxDB (`influxdb`) {#influxdb--influxdb}

| Property     | Value                                             |
| ------------ | ------------------------------------------------- |
| Port         | `8088` on your machine, `8086` in the container   |
| Image        | [`influxdb:2`](https://hub.docker.com/_/influxdb) |
| Organisation | `oibus`                                           |
| Bucket       | `oibus-bucket`                                    |
| Token        | `oibus-admin-token` (`INFLUXDB_TOKEN`)            |

Use it to test the InfluxDB [South](../guide/south-connectors/influxdb.mdx) and [North](../guide/north-connectors/influxdb.md) connectors, with the URL `http://localhost:8088`. The web interface of InfluxDB is at the same address, with the user `oibus` and the password `oibuspassword`.

The [simulator](#influxdb-thread) writes points to the bucket every 10 seconds. The data does not survive the removal of the container.

This Flux query reads the temperature of one sensor. OIBus replaces `@StartTime` and `@EndTime` with the time range:

```flux title="South-InfluxDB item query"
from(bucket: "oibus-bucket")
  |> range(start: @StartTime, stop: @EndTime)
  |> filter(fn: (r) => r._measurement == "temperature")
  |> filter(fn: (r) => r._field == "value")
  |> filter(fn: (r) => r.workshop == "workshop1" and r.sensor_id == "sensor1")
  |> keep(columns: ["_time", "_value", "workshop", "sensor_id"])
```

:::tip[Avoid reading a point twice]
In Flux, `range()` includes its start. The point at the exact end of a query would be read again by the next one. Add this filter to exclude it: `|> filter(fn: (r) => r._time > @StartTime)`.
:::

### MongoDB (`mongo`) {#mongodb--mongo}

| Property | Value                                     |
| -------- | ----------------------------------------- |
| Port     | `27017`                                   |
| Image    | [`mongo`](https://hub.docker.com/_/mongo) |

Use it to test the [MongoDB South connector](../guide/south-connectors/mongodb.mdx). The database is empty: the simulator does not write to it.

### FTP server (`ftp-server`) {#ftp-server--ftp-server-_profile-ftp_}

| Property | Value                                                     |
| -------- | --------------------------------------------------------- |
| Ports    | `21`, `20`, and `21100` to `21110` (passive mode)         |
| Image    | [`fauria/vsftpd`](https://hub.docker.com/r/fauria/vsftpd) |
| Files    | `docker/ftp/data/oibus/` on your machine                  |

Use it to test the FTP [South](../guide/south-connectors/ftp.mdx) and [North](../guide/north-connectors/ftp.md) connectors on `localhost:21`, with **Encryption** set to **None (plain FTP)**. The [simulator](#ftp--sftp-threads) adds a CSV file to the folder `/` every minute.

### SFTP server (`sftp-server`) {#sftp-server--sftp-server-_profile-ftp_}

| Property | Value                                               |
| -------- | --------------------------------------------------- |
| Port     | `2222`                                              |
| Image    | [`atmoz/sftp`](https://hub.docker.com/r/atmoz/sftp) |
| Files    | `docker/sftp/data/` on your machine                 |

Use it to test the SFTP [South](../guide/south-connectors/sftp.mdx) and [North](../guide/north-connectors/sftp.md) connectors on `localhost:2222`. The [simulator](#ftp--sftp-threads) adds a CSV file to the folder `/upload` every minute.

### Syslog receiver (`syslog-server`) {#syslog-server--syslog-server-_profile-logging_}

| Property | Value                            |
| -------- | -------------------------------- |
| Port     | `514` (UDP and TCP)              |
| Script   | `docker/syslog/syslog_server.py` |

It prints each line it receives, to show what the [syslog export](../guide/administration/engine-settings.mdx#syslog) of OIBus sends. In the logging settings of the engine, set **Host** to `localhost`, **Port** to `514`, and a UDP or TCP **Protocol**. Then watch the lines:

```bash
docker compose logs -f syslog-server
```

### Proxy (`squid-proxy`) {#squid-proxy--squid-proxy-_profile-proxy_}

| Property      | Value                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ |
| Port          | `3128`                                                                                     |
| Image         | [`ubuntu/squid`](https://hub.docker.com/r/ubuntu/squid)                                    |
| Configuration | `docker/squid/conf.d/auth.conf`. The script `docker/squid/entrypoint.sh` creates the user. |

This proxy requires a login and a password. Use it to test a connector behind a proxy, or the [upstream proxy](../guide/administration/engine-settings.mdx#forward-to-an-upstream-proxy) of the proxy server of OIBus, with the URL `http://localhost:3128`. To see the requests, run `docker compose logs -f squid-proxy`.

### OIBus (`oibus`) {#oibus-runtime--oibus-_profile-oibus_}

| Property    | Value                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------- |
| Port        | `2223`                                                                                       |
| Image       | [`ghcr.io/optimistiksas/oibus`](https://github.com/OptimistikSAS/OIBus/pkgs/container/oibus) |
| Data folder | `data-folder/`, at the root of the repository                                                |

The last stable version of OIBus, to test everything in Docker. It uses the same port and the same data folder as the development version: do not run both. See [Docker image](./docker.mdx).

### nginx (`nginx`) {#nginx--nginx-_profile-oibus_}

| Property      | Value                                     |
| ------------- | ----------------------------------------- |
| Ports         | `80` (HTTP), `443` (HTTPS)                |
| Image         | [`nginx`](https://hub.docker.com/_/nginx) |
| Configuration | `docker/nginx/`                           |

A reverse proxy in front of the `oibus` container. It needs the environment variable `DOMAIN` and TLS certificates in `docker/nginx/certs/`.

## Simulator (`simulator`) {#unified-simulator--simulator}

The script `docker/simulator/simulator.py` writes data to the Modbus server, the MQTT broker, the databases and the file servers. When a server is not started, it tries again every 10 seconds, and the others still receive their data.

Most values follow a sine wave, with 5 % of random noise: **Base** is the middle value, **Amplitude** the maximum difference, **Period** the duration of a cycle.

### Modbus values {#modbus-thread}

Updated every 2 seconds. Holding registers of one word (`uint16`):

| Protocol addr | Name        | Base | Amplitude | Period |
| :-----------: | ----------- | ---: | --------: | -----: |
|       0       | temperature |  250 |        50 |   60 s |
|       1       | humidity    |  600 |       200 |  120 s |
|       2       | pressure    |  100 |        30 |  180 s |
|       3       | vibration   |  250 |       200 |   30 s |
|       4       | co2         |  600 |       200 |  300 s |
|       5       | flow_rate   |  150 |        80 |   90 s |

Holding registers of other types:

| Protocol addr | Name             | Data type |    Base | Amplitude | Period |
| :-----------: | ---------------- | --------- | ------: | --------: | -----: |
|       6       | outdoor_temp     | int16     |       5 |        25 |  240 s |
|     7 – 8     | production_count | uint32    |  50 000 |    40 000 |  600 s |
|    9 – 10     | power_kw         | float     |    75.5 |      45.0 |  180 s |
|    11 – 12    | energy_balance   | int32     |       0 |     5 000 |  360 s |
|    13 – 16    | shaft_speed      | double    | 1 500.0 |     300.0 |  120 s |
|      17       | status_flags     | bitfield  |       — |         — |      — |

Each bit of `status_flags` changes on its own period:

| Bit | Name            | Period |
| :-: | --------------- | -----: |
|  0  | motor_running   |   60 s |
|  1  | fault_detected  |  300 s |
|  2  | maintenance_due |  600 s |
|  3  | overload        |  120 s |

Coils, on during the first half of each period:

| Protocol addr | Name         | Period |
| :-----------: | ------------ | -----: |
|       0       | pump_running |   30 s |
|       1       | valve_open   |   45 s |
|       2       | alarm_active |  120 s |
|       3       | machine_on   |   20 s |

The values of several words are written with the low word first, which matches the default settings of OIBus.

### MQTT topics {#mqtt-thread}

Published every 2 seconds.

#### Scalar topics {#scalar-topics}

These topics contain a single number, such as `23.5`:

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

#### JSON topics {#json-topics}

These topics contain JSON in different shapes. OIBus collects them as files: use them to test the [transformers](../guide/data-flow/transformers.mdx).

| Topic                   | Shape                                   |
| ----------------------- | --------------------------------------- |
| `workshop1/json/flat`   | Flat object (single reading)            |
| `workshop1/json/nested` | Nested objects                          |
| `workshop1/json/array`  | Array of readings (a batch)             |
| `workshop2/json/mixed`  | Every JSON scalar type + array + object |
| `workshop2/json/string` | A JSON string                           |
| `workshop2/json/number` | A bare JSON number                      |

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

### InfluxDB points {#influxdb-thread}

Written every 10 seconds. Each point has the tags `workshop` and `sensor_id`, and a field `value`:

| Measurement | Workshop  | Sensor id |   Base | Amplitude | Period |
| ----------- | --------- | --------- | -----: | --------: | -----: |
| temperature | workshop1 | sensor1   |   22.0 |       5.0 |   60 s |
| humidity    | workshop1 | sensor2   |   45.0 |      15.0 |   90 s |
| pressure    | workshop1 | sensor3   | 1010.0 |      20.0 |  120 s |
| temperature | workshop2 | sensor1   |   20.0 |       4.0 |   75 s |
| vibration   | workshop2 | sensor2   |    3.0 |       2.0 |   40 s |
| co2         | workshop2 | sensor3   |  500.0 |     150.0 |  200 s |

### PostgreSQL rows {#postgresql-thread}

Written every 10 seconds, one row for each sensor of the table above, in the table [`sensor_readings`](#postgresql--postgres).

### CSV files {#ftp--sftp-threads}

Sent every 60 seconds to the FTP server (folder `/`) and to the SFTP server (folder `/upload`), when the profile `ftp` is started. Each file has 5 to 30 rows, from the same sensors, and is named after its UTC time:

```csv title="sensors-20260923T103408Z.csv"
timestamp,workshop,sensor_id,measurement,value
2026-09-23T10:34:06.364+00:00,workshop1,sensor1,temperature,23.76
2026-09-23T10:34:06.618+00:00,workshop2,sensor3,co2,519.6
2026-09-23T10:34:06.945+00:00,workshop2,sensor3,co2,517.47
2026-09-23T10:34:07.099+00:00,workshop2,sensor1,temperature,21.59
```

- The file is first named `<name>.tmp`, then renamed. A connector that only reads `.*\.csv` files never sees an incomplete one.
- The simulator keeps the last 10 files on each server and deletes the others.

To get a file every 5 seconds:

```bash
docker compose --profile simulator run --rm -e FILE_UPDATE_INTERVAL=5 simulator
```

### Environment variables {#environment-variables}

The defaults suit the Docker Compose file. Change them to run the script elsewhere:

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

## Integration tests {#integration-tests}

The integration tests run a whole OIBus against real servers. They create connectors with the public API, change the data of the servers, and compare what OIBus sends with what was written.

They cover the OPC UA, Modbus, MQTT, PostgreSQL and SFTP South connectors, and the PostgreSQL, MQTT and File Writer North connectors. The test `upgrade` starts the tested OIBus on the data folder of a published 3.9 version, and checks that the configuration, the secrets, the certificates, the progress of the collection and the waiting data are kept.

They have their own servers, in `backend/integration/docker-compose.yml`, on other ports: you can keep the test stack running. With Docker started, run from `backend/`:

```bash
# Compile the backend and test it
pnpm run test:integration

# Run some tests only
pnpm run test:integration mqtt opcua

# Test a binary, as before a release
pnpm run test:integration --binary ../build/bin/macos-arm64/binaries/oibus

# Leave the servers running, for the next run
pnpm run test:integration --keep
```

The logs and the files of OIBus stay in `backend/integration/.run` until the next run. The published version is downloaded once, into `backend/integration/.cache`. Its version number and the digests of its archives are in `backend/integration/harness/previous-release.ts`.

GitHub Actions runs these tests [before it publishes a release](./release.mdx#integration).

## Useful commands {#useful-commands}

```bash
# See what the simulator writes
docker compose logs -f simulator

# Apply a change of a script or of a configuration file
docker compose --profile simulator up -d --force-recreate simulator
docker compose --profile iot up -d --force-recreate modbus-server bacnet-server
```
