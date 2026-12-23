export interface OIBusMQTTValue {
  topic: string;
  payload: string;
}

export interface OIBusOPCUAValue {
  nodeId: string;
  value: string | number | boolean;
}

export type OIBusSQLValue = string | number | boolean | null;

/** Rows written in a table: the same whatever the database, whose North connector builds the statements */
export interface OIBusSQLWrite {
  /** The name of the table, with its schema if needed: `schema.table` */
  table: string;
  /** Add the rows, or update the ones whose key is already in the table */
  mode: 'insert' | 'upsert';
  columns: Array<string>;
  /** The columns identifying a row, among `columns`. Used by the upsert only */
  keyColumns: Array<string>;
  /** The values of each row, in the order of `columns` */
  rows: Array<Array<OIBusSQLValue>>;
}

/** The value of a field: a number is written as a float, unless it is given as an integer, whose text keeps all its digits */
export type OIBusInfluxDBField = string | number | boolean | { integer: number | string };

/** A point written in InfluxDB: the same whatever its version */
export interface OIBusInfluxDBPoint {
  measurement: string;
  /** The tags identify the series of the point: another point with the same ones and the same time replaces it */
  tags: Record<string, string>;
  fields: Record<string, OIBusInfluxDBField>;
  /** The time of the point: an ISO date time */
  timestamp: string;
}

export interface OIBusModbusValue {
  address: string;
  value: number | boolean;
  modbusType: 'coil' | 'register';
}
