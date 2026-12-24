---
displayed_sidebar: useCasesSidebar
title: Use cases
sidebar_label: Use cases
description: Step-by-step OIBus tutorials - from OPC UA, Modbus, TwinCAT, SQL Server, PI or IP21 to OIAnalytics, Azure Blob Storage, Amazon S3 or files.
keywords: [OIBus tutorial, OIBus use case, industrial data collection, OPC UA, Modbus, SQL Server, OIAnalytics]
---

# Use cases

The use cases are tutorials: each one builds a complete data flow with OIBus, from an industrial data source to its destination.
You will find the network it needs, the settings to enter, and the result to expect.

| Use case                                                 | What you build                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| [OPC UA to OIAnalytics](./use-case-opcua.mdx)            | Send the values of an OPC UA server to OIAnalytics. The most common case, and a good first tutorial                |
| [Modbus to files](./use-case-modbus.mdx)                 | Read the registers of a PLC and write them in CSV files. You can follow it with a simulator, without cloud account |
| [TwinCAT ADS to OIAnalytics](./use-case-ads.mdx)         | Send the variables of a Beckhoff PLC to OIAnalytics, with OIBus on the PLC or on another machine                   |
| [SQL Server to Azure Blob Storage](./use-case-mssql.mdx) | Export the new rows of a table regularly, without duplicates, as CSV files in Azure                                |
| [PI System to OIAnalytics](./use-case-pi.mdx)            | Send the values recorded by an OSIsoft PI System to OIAnalytics                                                    |
| [Aspen IP21 to Amazon S3](./use-case-ip21.mdx)           | Query an Aspen InfoPlus.21 historian through ODBC, and store the results in Amazon S3                              |
| [Two networks, two OIBus](./use-case-advanced.mdx)       | Collect data from an isolated industrial network and from the enterprise network, with a single way out            |

:::tip[New to OIBus?]

Read [How data flows through OIBus](../guide/concepts/data-flow.mdx) first: it explains the South and North connectors, the items and
the transformers these tutorials use.

:::

The addresses, names and accounts of the tutorials are examples: replace them with yours.
