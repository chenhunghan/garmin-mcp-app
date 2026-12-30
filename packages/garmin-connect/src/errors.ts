export class GarminError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GarminError";
  }
}

export class GarminAuthError extends GarminError {
  constructor(message: string = "Authentication failed") {
    super(message);
    this.name = "GarminAuthError";
  }
}

/** Garmin refused the email and password, or the code. Its other answers to a login are GarminAuthErrors. */
export class GarminRefusedError extends GarminAuthError {
  constructor(message: string) {
    super(message);
    this.name = "GarminRefusedError";
  }
}

export class GarminMfaRequiredError extends GarminError {
  constructor(message: string = "MFA code required") {
    super(message);
    this.name = "GarminMfaRequiredError";
  }
}

/** The saved sign-in is there but can't be read or saved: not the same as signed out. */
export class GarminStorageError extends GarminError {
  constructor(message: string = "Couldn't read the saved sign-in") {
    super(message);
    this.name = "GarminStorageError";
  }
}

/** Non-2xx response from the Garmin Connect API. */
export class GarminApiError extends GarminError {
  readonly status: number;
  /** Garmin's own error detail from the response body, when it sent one. */
  readonly detail?: string;
  constructor(status: number, statusText: string, detail?: string) {
    super(
      `API error: ${status}${statusText ? ` ${statusText}` : ""}${detail ? `: ${detail}` : ""}`,
    );
    this.name = "GarminApiError";
    this.status = status;
    this.detail = detail;
  }
}

export class GarminRateLimitError extends GarminError {
  constructor(message: string = "Rate limit exceeded") {
    super(message);
    this.name = "GarminRateLimitError";
  }
}

export class GarminNetworkError extends GarminError {
  constructor(message: string = "Network error") {
    super(message);
    this.name = "GarminNetworkError";
  }

  /**
   * Wrap a fetch() rejection. Node reports every failure as "fetch failed" and
   * hides the real reason (DNS, TLS, proxy, ...) in `cause`, so surface it.
   */
  static fromFetchError(err: unknown, url: string): GarminNetworkError {
    const host = URL.canParse(url) ? new URL(url).host : url;
    const cause = err instanceof Error ? err.cause : undefined;
    const reason =
      cause instanceof Error ? cause.message : err instanceof Error ? err.message : "unknown error";
    return new GarminNetworkError(`Network request to ${host} failed: ${reason}`);
  }
}

/**
 * A change was sent, and whether Garmin made it isn't known. Refusals are
 * GarminApiErrors and GarminRateLimitErrors: only those can be sent again.
 */
export class GarminUnconfirmedError extends GarminError {
  constructor(reason: string) {
    super(`Garmin didn't confirm this change (${reason.trim()}).`);
    this.name = "GarminUnconfirmedError";
  }
}

export class GarminTokenExpiredError extends GarminError {
  constructor(message: string = "OAuth1 token expired, re-login required") {
    super(message);
    this.name = "GarminTokenExpiredError";
  }
}
