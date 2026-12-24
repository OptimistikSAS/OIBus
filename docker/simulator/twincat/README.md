# TwinCAT PLC simulator

A TwinCAT 3 project with two PLCs, used to test the [ADS south connector](../../../documentation/docs/guide/south-connectors/ads.mdx)
without a real PLC. Unlike the other simulators of this repository, it does not run in Docker: TwinCAT only runs on
Windows.

| PLC    | ADS port | Purpose                                                                  |
| ------ | -------- | ------------------------------------------------------------------------ |
| `PLC1` | 851      | Every data type, arrays, structures, edge cases, live values             |
| `PLC2` | 852      | Same live values as PLC1 (same addresses), and 1200 variables for volume |

```
OIBus PLC Simulator.sln    Solution to open in TwinCAT XAE
OIBus PLC Simulator/       PLC sources
items/                     Items to import in the OIBus ADS connectors
```

## Requirements

- Windows x64
- TwinCAT 3.1 Build 4024 (XAE and XAR). The project was written and tested with 4024.68.
- The user mode runtime `UmRT_Default`, installed with TwinCAT in `C:\TwinCAT\3.1\Runtimes`. It runs the PLCs as a normal
  Windows process, so it also works in a virtual machine.

## Run the simulator

1. Start the runtime: run `C:\TwinCAT\3.1\Runtimes\UmRT_Default\Start.bat` and leave the window open.
2. Open `OIBus PLC Simulator.sln` in TwinCAT XAE Shell.
3. In the toolbar, check that the platform is **TwinCAT RT (x64)** and select the target system **UmRT_Default**.
4. For PLC1 and PLC2, right-click the PLC project and tick **Autostart Boot Project**. This choice is not stored in the
   sources: without it, you must log in and start each PLC by hand (**PLC > Login**, then **PLC > Start**).
5. Select **TwinCAT > Activate Configuration** and accept the restart in Run mode. If TwinCAT asks for a license, generate
   the 7-day trial license by typing the displayed code. Repeat this when it expires.

Both PLCs must now be in the **Run** state.

### Troubleshooting

| Message                                                                     | Cause                                                                        |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Error (hr=0x98410021) loading boot project`, then `AdsError: 1804 (0x70c)` | Built for the wrong platform. Select **TwinCAT RT (x64)** and activate again |
| `License Violation: License 'TC3 PLC' not found`                            | The trial license is missing or expired on this runtime                      |

## Connect OIBus

Create one ADS south connector per PLC. With OIBus on the same machine as TwinCAT:

| Setting             | PLC1              | PLC2              |
| ------------------- | ----------------- | ----------------- |
| Net ID              | `192.168.4.1.1.1` | `192.168.4.1.1.1` |
| Port                | `851`             | `852`             |
| PLC name            | `PLC1.`           | `PLC2.`           |
| Router address, ... | leave empty       | leave empty       |

`192.168.4.1.1.1` is the default Net ID of `UmRT_Default` (see `Start.bat`).

To read structures, add these entries to **Structure filtering**:

| Structure name     | Fields          |
| ------------------ | --------------- |
| `ST_Example`       | `*`             |
| `ST_Motor`         | `Speed,Running` |
| `ST_Machine`       | `*`             |
| `Tc2_Standard.TON` | `ET,Q`          |
| `ST_Bits`          | `*`             |
| `U_RawReal`        | `*`             |

Then import the items (delimiter `,`). The files use the item format of OIBus 4 and the default `Every 10 seconds` scan mode. 4.0.0-beta-0 imports them but ignores the `caching` column.

| File                        | Connector | Items                                                      |
| --------------------------- | --------- | ---------------------------------------------------------- |
| `items/plc1-items.csv`      | PLC1      | 62: types, arrays, structures, live values                 |
| `items/plc1-edge-cases.csv` | PLC1      | 24: difficult values, unsupported types, element addresses |
| `items/plc2-items.csv`      | PLC2      | 1225: live values and volume                               |

In `plc1-items.csv`, four live values have a caching strategy: `Sine` (threshold of 5% of the range), `Noise` (absolute
threshold of 0.4), `MinuteOfHour` (on change) and `Unchanging` (on change, and at least every minute). The same variables
have none in `plc2-items.csv`, so that both can be compared.

If OIBus runs on another machine, declare it in the TwinCAT static routes and fill in the router settings, as described in
the [connector documentation](../../../documentation/docs/guide/south-connectors/ads.mdx#remote-ams-server).

## Test cases

### PLC1

| Variables       | What it tests                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GVL_Types`     | Each elementary type with a fixed value, mostly the limits of the type. The expected values are in the declaration  |
| `GVL_Arrays`    | Arrays starting at 0, at 1 and at a negative index, a matrix, arrays of BOOL, REAL, STRING, ENUM, DT and structures |
| `GVL_Structs`   | `ST_Machine`: structure with an enumeration, an array and a nested structure. `Motor`: simple structure             |
| `GVL_EdgeCases` | Empty, accented, 255-character strings, NaN, infinity, 64-bit integers, alias, subrange, union, unsupported types   |
| `GVL_Test1`     | Original variables of the project. `IncrementingValue` now changes every 500 ms and `TestTimer` runs continuously   |
| `GVL_Dynamic`   | Live values, see below                                                                                              |

### PLC2

| Variables     | What it tests                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `GVL_Dynamic` | Same addresses as PLC1: the **PLC name** setting must keep the points apart. The period is 20 s instead of 60 s            |
| `GVL_Load`    | `Tag0001` to `Tag1200`, each holding its own number: more than two batches of 500. `Values`: array of 1000 moving elements |
| `GVL_Test2`   | Same as `GVL_Test1`                                                                                                        |

### Live values (`GVL_Dynamic`)

| Variable           | Behavior                                            | Useful for                     |
| ------------------ | --------------------------------------------------- | ------------------------------ |
| `Counter`          | +1 every 500 ms                                     | Detecting missed reads         |
| `Toggle`, `Square` | Every 500 ms / twice per period                     | Boolean as text or integer     |
| `Sine`, `Ramp`     | 0 to 100, `CyclePeriod` seconds, based on UTC clock | Charts                         |
| `Random`, `Noise`  | 0 to 100 / 99.5 to 100.5, every 500 ms              | Caching with a threshold       |
| `State`            | Next state every 5 s, including a negative value    | Enumeration as text or integer |
| `Message`          | New text every 500 ms                               | Strings                        |
| `MinuteOfHour`     | Changes every minute                                | Caching on change              |
| `Unchanging`       | Always 42                                           | Caching on change              |
| `UtcNow`           | PLC clock                                           | Dates                          |

`CyclePeriod` can be written online to change the period.

## Known results that differ from the PLC

The PLC values are correct: these are limits of the connector. Update this list when they are fixed.

| Item                             | Result                                |
| -------------------------------- | ------------------------------------- |
| `StringEmpty`                    | No point                              |
| `RealNaN`, `RealInfinity`        | `null`                                |
| `WstringValue`, `Bits`           | No point, warning "not supported yet" |
| `DoesNotExist` (unknown address) | No point, error in the logs           |

The elements of an array are numbered from 0 whatever the PLC index is: `IntOneBased.0` is `IntOneBased[1]`, and
`IntMatrix.1.2` is `IntMatrix[1,2]`.

### In older versions

Observed in December 2026 with the ADS connector of OIBus 3.9.8. 3.9.9, 3.9.10 and 4.0.0-beta-0 have the same bugs.

**Scheduled reads give another result than the "test item" button**
([issue 5416](https://github.com/OptimistikSAS/OIBus/issues/5416)):

| Item                                       | Test item             | Scheduled read                                 |
| ------------------------------------------ | --------------------- | ---------------------------------------------- |
| Enumerations                               | `Running` or `100`    | `null`                                         |
| Arrays of numbers                          | One point per element | One point holding only the first element       |
| `BoolArray`, `StringArray`                 | One point per element | One point holding the whole array              |
| `MotorArray`, `TestARRAY2`                 | One point per field   | One incomplete point                           |
| `Machines`, with `ST_Machine` in filtering | One point per field   | **Error, all items of the same read are lost** |

With these versions, remove `ST_Machine` from the structure filtering.

**Not specific to scheduled reads** (the first two rows:
[issue 5422](https://github.com/OptimistikSAS/OIBus/issues/5422)):

| Item                                               | Result                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `DATE`, `DT` (`DateValue`, `DtValue`, `UtcNow`...) | No point                                                                                |
| `LwordValue`, `LtimeValue`                         | **Error. A scheduled read loses all its other items**: disable them with these versions |
| `LintUnsafe`, `UlintMax`                           | Rounded: `9007199254740992`, `18446744073709552000`                                     |
| `DoesNotExist` (unknown address)                   | In 3.9.9, 3.9.10 and 4.0.0-beta-0, a scheduled read loses all its other items           |
| `IntMatrix`, `IntNegative`                         | No point with "test item"                                                               |

## Change the project

- Add a new variable list with **Link Always** enabled (in its properties). Otherwise variables that no program uses are
  not visible through ADS.
- Computing `0.0 / 0.0` or `1.0 / 0.0` stops the PLC. `MAIN` writes the bits of NaN and infinity directly instead.
- Build output, boot files, libraries and licenses are ignored by Git. Do not commit them.
