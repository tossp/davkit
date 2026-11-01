export class DavError extends Error {
  constructor(
    readonly status: number | null,
    readonly method: string,
    message = `DAV ${method} failed${status === null ? '' : ` (HTTP ${status})`}`,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class DavConflictError extends DavError {
  constructor(method: string) {
    super(412, method);
  }
}

export class DavProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DavProtocolError';
  }
}
