export class AppError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.exitCode = exitCode;
  }
}

export class ConfigError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 2, options);
  }
}

export class AuthError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 3, options);
  }
}

export class NetworkError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 4, options);
  }
}

export class OutputError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 5, options);
  }
}
