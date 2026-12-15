import type { EngineSettingsCommandDTO, RegistrationSettingsCommandDTO } from './engine.model';
import type { NorthConnectorCommandDTO } from './north-connector.model';
import type { ScanModeCommandDTO } from './scan-mode.model';
import type { SouthConnectorCommandDTO } from './south-connector.model';

/**
 * The account OIBus creates at its first start, with every right
 */
export interface InitAdminDTO {
  /**
   * @example "admin"
   */
  login: string;
  /**
   * Its password, from 8 to 128 characters. `null` keeps the default password, which must be changed at the first sign-in
   * before any other request is accepted.
   */
  password: string | null;
}

/**
 * The configuration of a new OIBus: the `oibus.init.json` file of its data folder, applied at its first start, then
 * deleted. Each section takes the body of the request of the public API that creates it, and every section is optional.
 * Connectors refer to their scan modes by name (`scanModeName`).
 */
export interface OIBusInitFileDTO {
  /** The engine settings, as `PUT /api/engine` takes them */
  engine?: EngineSettingsCommandDTO;
  admin?: InitAdminDTO;
  /** Created as `POST /api/scan-modes` creates them, before the connectors */
  scanModes?: Array<ScanModeCommandDTO>;
  /** Created as `POST /api/north` creates them */
  northConnectors?: Array<NorthConnectorCommandDTO>;
  /** Created as `POST /api/south` creates them */
  southConnectors?: Array<SouthConnectorCommandDTO>;
  /**
   * The registration to OIAnalytics, sent as `POST /api/oianalytics/register` sends it once OIBus has started, and sent
   * again until OIAnalytics answers. `null` does not register.
   */
  registration?: RegistrationSettingsCommandDTO | null;
}
