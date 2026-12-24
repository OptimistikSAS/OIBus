---
title: Console North connector
sidebar_label: Console
description: Display the data collected by OIBus in the console, to check a South connector or a transformer while setting up a data flow.
keywords: [OIBus console, debug, troubleshooting, standard output, test a data flow]
---

# Console North connector

The Console North connector of OIBus displays what it receives in the console of the OIBus process. Use it to check a South connector
or a [transformer](../data-flow/transformers.mdx) while you set up a data flow. It sends the data nowhere.

## At a glance {#at-a-glance}

| Characteristic | Value                                    |
| -------------- | ---------------------------------------- |
| Writes         | The standard output of the OIBus process |
| Data accepted  | Files and record lists                   |
| Network        | None                                     |
| Platforms      | Windows, Linux, macOS                    |

## Settings {#specific-settings}

| Setting     | Description                                                                                                         | Example value |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Verbose** | Enabled (default): show the data in a table. Disabled: only show the number of values, or that a file was received. | Enabled       |

## Data to display {#data-to-send}

What the console shows depends on the transformer of the source:

| Data of the source                                                     | Transformer                                                | With **Verbose**                                      |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| Rows of a CSV or JSON file                                             | [Records](../data-flow/transformers.mdx#records-from-file) | A table of the rows, with all their fields            |
| Any file                                                               | [File](../data-flow/transformers.mdx#file-from-file)       | The name and the size of the file                     |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) | [File](../data-flow/transformers.mdx#file-from-records)    | The name and the size of the file holding the records |

The data of a source without a transformer is not displayed. To see the values of a record list, use the
[test of the transformer](../data-flow/transformers.mdx#testing-a-transformer-against-a-real-south-item) or a [File writer](./file-writer.md) North connector.

## See the console of a service {#using-the-console-in-production}

OIBus installed as a service has no visible console. To see it:

1. Stop the OIBus service.
2. Open a terminal with administrator rights, in the installation folder of OIBus.
3. Run `go.bat` on Windows, or `./go.sh` on Linux: OIBus starts in the terminal.
4. When you have finished, stop OIBus in the terminal, then **start the service again**.

## Best practices {#best-practices}

- Disable or delete the connector once the data flow works, to keep the console readable.
- To keep the data, use a [File writer](./file-writer.md) North connector.
