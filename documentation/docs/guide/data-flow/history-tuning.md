---
title: Tuning how OIBus reads history
sidebar_label: History tuning
description: Tune how the history-capable South connectors of OIBus query their source, with the read interval, read delay, time offsets and recovery strategy.
keywords: [max read interval, read delay, time offset, late data, recovery strategy, historian, backlog, missing data]
---

# Tuning how OIBus reads history

The South connectors that read a historian or a database ask it for a period of time at each run. This page explains how
OIBus computes this period, and how to tune it when a source is slow, when it stores its values late, or when a long
interruption must be caught up. The default values suit most sources.

These settings belong to the items and groups of the
[history-capable connectors](./history-queries.md#compatible-south-connectors): see
[Item fields](../south-connectors/common-settings.md#item-fields). They do not apply to the connectors that only read current data, such as MQTT, Modbus or the file
connectors.

## Quick reference {#quick-reference}

| Goal or symptom                                                 | Setting to change                                                                                           |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The source times out or runs out of memory                      | Lower [**Max read interval**](#choosing-the-right-value-for-max-read-interval)                              |
| The source refuses or slows down repeated requests              | Raise [**Read delay**](#choosing-the-right-value-for-read-delay)                                            |
| Catching up is slow because of the pauses                       | Raise **Max read interval**, or lower **Read delay**                                                        |
| Values are missing, and duplicates are acceptable               | [Negative **Start time offset**](#start-time-offset-re-request-a-safety-cushion)                            |
| Values are missing, and duplicates are not acceptable           | [Negative **End time offset**](#end-time-offset-dont-touch-the-fuzzy-region-at-all)                         |
| Current values must appear first after an interruption          | [**Recovery strategy**](#recovery-strategy-order-and-durability-during-catch-up): **From newest to oldest** |
| A source without new data is queried with more and more queries | [**When no data is found**](#when-no-data-is-found-sparse-sources): **Skip this period next time**          |

## How a run works {#the-history-query-strategy}

:::concept[What is the tracked instant?]
The **tracked instant** is the timestamp of the most recent data OIBus retrieved for an item or a group. It is a bookmark: the next
run asks the source for what comes after it. If OIBus stops for a day, the bookmark does not move, and the next run asks for the
whole day. See [Tracked instant](../south-connectors/common-settings.md#max-instant-tracking).
:::

At each run of an item or a group, OIBus:

1. **Computes the window**, from the tracked instant to now. The **Start time offset** is added to its start, and the **End time offset** to
   its end. On the first run, without tracked instant, the window starts one **Max read interval** ago (one hour when it is `0`).
   When the end is not after the start, the run is skipped with a warning, and the tracked instant does not move.
2. **Splits the window** into sub-intervals of at most **Max read interval** seconds. With `0`, the window is not split.
3. **Queries each sub-interval**, with a pause of **Read delay** milliseconds between two queries. The **Recovery strategy** sets the order.
4. **Moves the tracked instant** to the most recent data: after each sub-interval with **From oldest to newest**, or once they are all read with
   **From newest to oldest**.

```
tracked instant                                                            now
|                                                                            |
Start time offset                                              End time offset
v                                                                            v
+----------------------------- effective window -----------------------------+

+---sub-interval 1---+---sub-interval 2---+---sub-interval 3---+----last-----+
                                          ^
                                Read delay pause here
```

The offsets apply once, to the two ends of the window, and never to each sub-interval. A negative offset moves an end
earlier, a positive one moves it later.

## Max read interval: limit the size of a query {#max-read-interval-bounding-how-much-a-single-query-asks-for}

**Max read interval** protects the source and OIBus from a query that returns too much data.

### Example: a long interruption {#example-a-wide-backlog}

A connector reads 200 tags, with one value per second: about 720,000 rows per hour. It is stopped for 24 hours for maintenance.

- Without split, the next run asks for more than 17 million rows in one query. The source may time out, lock a table or run out of
  memory.
- With a **Max read interval** of `3600`, OIBus runs 24 queries of about 720,000 rows. With **From oldest to newest**, a restart in the middle only
  repeats the hour being read.

### Choosing the value {#choosing-the-right-value-for-max-read-interval}

- **Start from what the source and the network can return in one query.** See
  [Data rate and cache sizing](../administration/sizing.mdx) to convert a number of values into a size.
- **Plan for the longest interruption you expect**, such as a weekend, and not for the normal situation where each window is small.
- **Use `0` only for a source with little data**: after a long stop, the whole period is read in one query.

:::warning[SQL, InfluxDB and REST: use both variables]
For these connectors, OIBus replaces `@StartTime` and `@EndTime` in the query with the limits of each sub-interval:

```sql
SELECT *
FROM sensor_data
WHERE timestamp > @StartTime
  AND timestamp <= @EndTime
```

- **When a variable is missing**, the window is not split, since each query would return the same data. OIBus reads it at once and logs a
  warning.
- **Do not shift a variable in the query**, as in `@StartTime - INTERVAL 1 HOUR`. The shift applies to every sub-interval: a shift of
  one hour on sub-intervals of 10 minutes reads each row about 7 times. OIBus logs a warning when it detects it. Use the
  [offsets](#startend-time-offset-when-the-source-is-still-processing-the-values) instead.

:::

These warnings are logged once for each item or group until the connector restarts. OPC UA, OPC Classic and OSIsoft PI have no
query to write: they always apply the sub-intervals.

## Read delay: pause between queries {#read-delay-pacing-consecutive-sub-queries}

**Read delay** spares the source a burst of queries when a window is split. It is useful for an API that limits the number of requests, a
production database, or a small historian.

### Effect on the duration of a catch-up {#the-interaction-of-read-delay-with-max-read-interval}

```
Total delay ≈ (number of sub-intervals − 1) × Read delay
```

For 24 hours to catch up, with a **Read delay** of one second:

| **Max read interval** | Sub-intervals | Total delay      |
| --------------------- | ------------: | ---------------- |
| `3600` (1 hour)       |            24 | 23 seconds       |
| `60` (1 minute)       |         1,440 | About 24 minutes |

When you lower **Max read interval**, check what it does to the time needed to catch up.

### Choosing the value {#choosing-the-right-value-for-read-delay}

| Situation                                                   | Adjustment                                           |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| The source refuses requests, limits them, or slows down     | Raise **Read delay**                                 |
| Catching up takes too long                                  | Lower **Read delay**, or raise **Max read interval** |
| The source has no such limit, such as a local database file | `0` is fine                                          |

## Time offsets: read late data {#startend-time-offset-when-the-source-is-still-processing-the-values}

Use the offsets when values are missing in OIBus although they are in the source. The typical symptoms are:

- the number of tags or values changes from one run to the next;
- the same query, run again later on the same period, returns more values.

### Why values are missed {#why-this-happens}

Most sources store a value some time after its timestamp. A database may insert its rows in batches. An OPC UA server may
keep new samples in memory before it writes them. A historian may store the tags of a same instant one after the other.

#### Effect on OIBus {#how-does-this-impact-oibus}

OIBus cannot know that a value is not stored yet. It moves the tracked instant to the most recent timestamp it received. The next
run starts from there, and never reads the values stored in the meantime with an earlier timestamp.

This often happens with a group: tag A is already stored when OIBus reads the group, tag B is not. The tracked instant of the group moves
with tag A, and the value of tag B is missed.

### Start time offset: read again {#start-time-offset-re-request-a-safety-cushion}

A **negative Start time offset** reads again the end of the previous period. With `-2000`, each run starts 2 seconds earlier. A late value is
retrieved as soon as possible, but the values already read are received again: the target must accept duplicates.

Choose a value slightly larger than the delay of the source. If you do not know it, start with `-5000`, then reduce it as long as no value
is missing.

### End time offset: wait {#end-time-offset-dont-touch-the-fuzzy-region-at-all}

A **negative End time offset** leaves out the most recent period, which the source may not have stored completely. The next run reads it. There
are no duplicates, but these values arrive one run later.

### Example: a source with a delay of 2 seconds {#example-a-2-second-commit-lag-visualized}

A source stores its values 2 seconds after their timestamp, and OIBus reads it every 5 seconds. The last 2 seconds of each window are
not stored yet:

- `███` is requested, but not stored yet: the source returns nothing for it.
- `▒▒▒` is requested again, now that it is stored.

```
No offset: the last 2 seconds are lost at every run
  run @:15   [:10 ─────────── :13 ███ :15)        tracked instant → :15
  run @:20   [:15 ─────────── :18 ███ :20)        tracked instant → :20   (:13-:14 never read again: LOST)
  run @:25   [:20 ─────────── :23 ███ :25)        tracked instant → :25   (:18-:19 never read again: LOST)

Start time offset = -2 s: they are read again, with duplicates
  run @:15   [:08 ▒▒▒ :10 ─────────── :13 ███ :15)   tracked instant → :15
  run @:20   [:13 ▒▒▒ :15 ─────────── :18 ███ :20)   :13-:14 now stored: RECOVERED
  run @:25   [:18 ▒▒▒ :20 ─────────── :23 ███ :25)   :18-:19 now stored: RECOVERED

End time offset = -2 s: they are read by the next run, without duplicates
  run @:15   [:10 ─────────── :13)                   tracked instant → :13
  run @:20               [:13 ─────────── :18)       :13-:14 read here, one run later
  run @:25                           [:18 ─────────── :23)   :18-:19 read here, one run later
```

### Choosing the right offset {#choosing-the-right-solution}

| Situation                                                                          | Use                                       |
| ---------------------------------------------------------------------------------- | ----------------------------------------- |
| Values are sometimes stored late, and duplicates are harmless                      | Negative **Start time offset**            |
| The most recent data is incomplete, or duplicates are not acceptable               | Negative **End time offset**              |
| The items of a group are not all stored at the same time (OPC UA, OPC Classic, PI) | Negative **End time offset** on the group |
| The clock of OIBus is behind the clock of the source                               | Positive **End time offset**              |

In the last case, a positive offset equal to the difference between the clocks lets OIBus read up to the current time of the source.

## Recovery strategy: order of a catch-up {#recovery-strategy-order-and-durability-during-catch-up}

**Recovery strategy** matters when a window is split, for example after an interruption:

|                                | **From oldest to newest** (default)     | **From newest to oldest**                 |
| ------------------------------ | --------------------------------------- | ----------------------------------------- |
| Order                          | Chronological                           | Most recent sub-interval first            |
| Current values                 | Available once the catch-up is finished | Available immediately                     |
| Tracked instant                | Saved after each sub-interval           | Saved once all the sub-intervals are read |
| After a stop during a catch-up | Resumes at the interrupted sub-interval | Reads the whole window again              |

Keep the default for most connectors. Choose **From newest to oldest** when a dashboard needs the current values first.

## When no data is found {#when-no-data-is-found-sparse-sources}

By default (**Query the same period again next time**), only new data moves the tracked instant. When a source has no new data for a long time,
the window grows at each run, and so does the number of queries. For example, with a last value 25 days old and a **Max read interval** of 2
hours, each run makes about 300 queries, and 12 more every day. They delay the other items of the connector.

With **Skip this period next time**, a period read completely without new data moves the tracked instant to its end:

- after each empty sub-interval with **From oldest to newest**;
- at the end of the run, when all the sub-intervals are empty, with **From newest to oldest**.

A query interrupted by a stop of the connector does not move the tracked instant, and it never moves beyond the time of the query.

:::warning[Late data can be missed]
With **Skip this period next time**, data stored later with a timestamp in a skipped period is only read within a negative **Start time
offset**. Choose this option for sources with rare data, stored soon after its timestamp. Otherwise, keep the default.
:::

## A complete example {#putting-it-together-a-real-life-example}

An MSSQL connector reads 200 tags, with one value per second. The database stores its rows up to 1.5 seconds late. After a maintenance, the
catch-up must resume where it stopped if it is interrupted.

| Setting               | Value                 | Why                                                                          |
| --------------------- | --------------------- | ---------------------------------------------------------------------------- |
| **Max read interval** | `900`                 | 15 minutes, about 180,000 rows per query, which the database returns quickly |
| **Read delay**        | `500`                 | Leaves time for the other users of the database                              |
| **Start time offset** | `-2000`               | Slightly more than the 1.5 seconds of delay                                  |
| **Recovery strategy** | From oldest to newest | A restart only repeats the sub-interval being read                           |

To show the current values first after a long interruption, use **From newest to oldest** and keep the other values. A restart
during the catch-up then reads the whole period again.

## Common mistakes {#common-pitfalls}

- **A Max read interval too large.** The first run after a long stop becomes a query the source cannot answer.
- **A Max read interval too small.** Thousands of small queries, each followed by the **Read delay**, make the catch-up very long.
- **Expecting an offset on each sub-interval.** The offsets apply to the whole window, before it is split.
- **An End time offset longer than the schedule.** Right after the first run, the end of the window may stay before the tracked
  instant. The runs are skipped with a warning until enough time has passed. No data is lost.
- **Changing these settings on a running connector.** The new values apply from the current tracked instant. A large change can cause a
  small gap or duplicates at the boundary. See
  [Tracked instant](../south-connectors/common-settings.md#behaviour-when-configuration-changes).
