import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';

import { Observable } from 'rxjs';

import { OIBusConnectionTestResult } from '@oibus/shared/domain/engine.model';
import { PresentedServerIdentity, ServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { extractErrorMessage } from '../../shared/extract-error-message';
import { ObservableState } from '../../shared/save-button/save-button.component';

/**
 * The test of the export of the logs to a server (Loki, syslog) in the logging settings, and the identity of the server
 * reviewed and trusted in the form: the export runs in the thread of the log transports, which can't keep an identity pending,
 * so the test is where the identity of a server whose certificate does not validate is reviewed.
 */
export class LogExportTest {
  readonly state = new ObservableState();
  readonly success = signal(false);
  readonly error = signal<string | null>(null);
  /** The identity the server presented at the last test when its certificate does not validate, to review and trust */
  readonly serverIdentity = signal<PresentedServerIdentity | null>(null);
  /**
   * The identity of the server trusted in the form, not saved yet: the tests trust it, and saving the settings adds its
   * certificate to the store and selects it. Dropped when the settings export the logs to another server.
   */
  readonly trustedIdentity = signal<ServerIdentity | null>(null);
  private trustedEndpoint: string | null = null;
  /** The server the last test connected to: the identity it presented is only reviewed for this one */
  private testedEndpoint: string | null = null;

  /** @param endpoint the server the settings export the logs to, and how its certificate is validated */
  private readonly endpoint: () => string;

  constructor(endpoint: () => string) {
    this.endpoint = endpoint;
  }

  /** Drops the identities reviewed or trusted for another server than the one of the settings */
  settingsChanged() {
    if (this.trustedIdentity() && this.endpoint() !== this.trustedEndpoint) {
      this.trustedIdentity.set(null);
    }
    if (this.serverIdentity() && this.endpoint() !== this.testedEndpoint) {
      this.serverIdentity.set(null);
    }
  }

  /** Runs the test, showing the identity of the server when its certificate does not validate */
  run(test: Observable<OIBusConnectionTestResult>) {
    this.success.set(false);
    this.error.set(null);
    this.serverIdentity.set(null);
    this.testedEndpoint = this.endpoint();
    test.pipe(this.state.pendingUntilFinalization()).subscribe({
      next: result => {
        if (result.serverIdentity && result.serverIdentity.status !== 'trusted') {
          // nothing was sent to the server: the user reviews its identity first
          this.serverIdentity.set(result.serverIdentity);
          return;
        }
        this.success.set(true);
      },
      error: (httpError: HttpErrorResponse) => this.error.set(extractErrorMessage(httpError))
    });
  }

  /** Trusts the identity the server presented in the form (saved with the settings) */
  trust(identity: ServerIdentity) {
    this.trustedIdentity.set(identity);
    this.trustedEndpoint = this.endpoint();
  }
}
