/** Prerequisite: no account-recovery route without a passkey or a 72 h delay with notice on every registered channel. */
export interface Route { path: string; recovery: boolean; requires: ("passkey" | "second_passkey" | "delay_72h_notify_all" | "email_link" | "support_call" | "sms")[] }
export function unsafeRecoveryRoutes(routes: readonly Route[]): string[] {
  return routes.filter((r) => r.recovery && !r.requires.some((q) => q === "passkey" || q === "second_passkey" || q === "delay_72h_notify_all")).map((r) => r.path);
}
