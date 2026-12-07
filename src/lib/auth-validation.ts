export const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,23}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72;

export type AuthValidationCode =
  | "usernameRequired"
  | "usernameInvalid"
  | "passwordRequired"
  | "passwordWeak"
  | "confirmPasswordRequired"
  | "passwordMismatch"
  | "captchaRequired";

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

export function validateUsername(raw: unknown): AuthValidationCode | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return "usernameRequired";
  }
  const trimmed = raw.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    return "usernameInvalid";
  }
  return null;
}

export function validatePassword(raw: unknown): AuthValidationCode | null {
  if (typeof raw !== "string" || !raw) {
    return "passwordRequired";
  }
  if (
    raw.length < PASSWORD_MIN_LENGTH ||
    raw.length > PASSWORD_MAX_LENGTH ||
    !/[a-zA-Z]/.test(raw) ||
    !/\d/.test(raw)
  ) {
    return "passwordWeak";
  }
  return null;
}

export function validateConfirmPassword(
  password: unknown,
  confirmPassword: unknown
): AuthValidationCode | null {
  if (typeof confirmPassword !== "string" || !confirmPassword) {
    return "confirmPasswordRequired";
  }
  if (password !== confirmPassword) {
    return "passwordMismatch";
  }
  return null;
}

export function validateCaptchaInput(raw: unknown): AuthValidationCode | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return "captchaRequired";
  }
  return null;
}
